import "reflect-metadata";
import { AsyncResource } from "node:async_hooks";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import { AppModule, type AppOptions } from "./app.module";
import {
  readGithubChecksPublishPrivateKey,
  readGithubIssuesPrivateKey,
  readWorkerApiPrivateKey,
  type AppConfig,
} from "./config";
import { GithubAppJwtSigner } from "./github/client/app-jwt";
import { GithubHttpClient } from "./github/client/github-http";
import { InstallationTokenProvider } from "./github/client/installation-token";
import type { WorkerRunDeps } from "./runs/worker-run.service";
import { createLlmProxyMiddleware } from "./llm-proxy/llm-proxy";
import { RunQueue } from "./runs/run-queue.service";
import { DB_POOL } from "./tokens";
import { RedactingLogger } from "./logger";
import { jsonOnlyContentTypeMiddleware } from "./json-content-type";
import { requestContextMiddleware } from "./request-context";
import { securityHeadersMiddleware } from "./security-headers";

const MAX_WEBHOOK_BODY_BYTES = 5 * 1024 * 1024;
const MAX_WEBHOOK_DRAIN_BYTES = 16 * 1024 * 1024;
// D6-4b: propose-patch carries up to 400k characters of file content; JSON escaping can roughly double it.
const MAX_WORKER_PATCH_BODY_BYTES = 2 * 1024 * 1024;
const WORKER_PATCH_PATH_RE = /^\/[0-9a-fA-F-]{36}\/propose-patch\/?$/;

/** Create the HTTP app with baseline hardening. Shared by main.ts and tests. */
export async function createApp(options: AppOptions): Promise<INestApplication> {
  // Read & validate GitHub App key before NestFactory.create so startup errors reject cleanly instead of Nest aborting.
  const githubIssuesPrivateKey =
    options.githubIssuesPrivateKey ?? readGithubIssuesPrivateKey(options.config);
  const githubChecksPrivateKey =
    options.githubChecksPrivateKey ?? readGithubChecksPublishPrivateKey(options.config);
  const workerRunDeps = options.workerRunDeps !== undefined ? options.workerRunDeps : buildWorkerRunDeps(options);
  const logger = new RedactingLogger();
  logger.setLogLevels(["error", "warn", "log"]);
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot({ ...options, githubIssuesPrivateKey, githubChecksPrivateKey, workerRunDeps }),
    { logger },
  );
  app.disable("x-powered-by");
  // Only listed proxies (e.g. the NPM server) may supply X-Forwarded-*; default trusts nobody.
  app.set("trust proxy", options.config.trustedProxies.length ? options.config.trustedProxies : false);

  // Establish server-generated request ID & AsyncLocalStorage context before every other middleware.
  app.use(requestContextMiddleware);

  // Attach security headers before every other middleware (including raw webhook and body parsers).
  app.use(securityHeadersMiddleware);

  // Enforce application/json on write requests with a body before Express body parsers (F-05).
  app.use(jsonOnlyContentTypeMiddleware);

  // Larger JSON limit for the one worker route that sends files; every other route keeps the default limit.
  if (options.config.workerApi?.coding?.enabled) {
    app.use("/worker-api/v1/runs", (req: Request, res: Response, next: NextFunction) => {
      if (req.method !== "POST" || !WORKER_PATCH_PATH_RE.test(req.path)) {
        next();
        return;
      }
      readLimitedJson(req, res, next, MAX_WORKER_PATCH_BODY_BYTES);
    });
  }

  // SDK-1 (ADR-013 §2.2): LLM proxy for sdk_agent runs. Reads its own size-limited body and answers every path under
  // /llm-proxy itself; with SDK_AGENT_ENABLED off it passes through and the route does not exist.
  app.use(
    "/llm-proxy",
    createLlmProxyMiddleware({
      pool: app.get(DB_POOL),
      config: options.config,
      runQueue: app.get(RunQueue),
      secretResolverDeps: options.llmProxySecretResolverDeps,
      fetchImpl: options.llmProxyFetch,
    }),
  );

  // Capture raw bytes for POST /webhooks/github (5 MiB limit) without altering body limits on other routes.
  // Registered before app.init() so it runs ahead of Nest's global JSON/urlencoded body parsers.
  app.use("/webhooks/github", (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "POST" || (req.path !== "/" && req.path !== "")) {
      next();
      return;
    }
    // Prevent Express body-parser from reading or JSON-parsing this request stream.
    (req as Request & { _body?: boolean })._body = true;

    if (!options.config.githubWebhook.enabled) {
      next();
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let tooLarge = false;
    let responded = false;

    const send413 = () => {
      if (responded) return;
      responded = true;
      res.status(413).json({ statusCode: 413, message: "payload_too_large" });
    };

    const contentLengthHeader = req.headers["content-length"];
    if (typeof contentLengthHeader === "string" && /^\d+$/.test(contentLengthHeader)) {
      const declaredLength = Number(contentLengthHeader);
      if (declaredLength > MAX_WEBHOOK_DRAIN_BYTES) {
        res.setHeader("Connection", "close");
        send413();
        req.destroy();
        return;
      }
      if (declaredLength > MAX_WEBHOOK_BODY_BYTES) {
        tooLarge = true;
      }
    }

    req.on(
      "data",
      AsyncResource.bind((chunk: Buffer | string) => {
        if (responded) return;
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        totalBytes += buf.length;
        if (totalBytes > MAX_WEBHOOK_DRAIN_BYTES) {
          tooLarge = true;
          chunks.length = 0;
          res.setHeader("Connection", "close");
          send413();
          req.destroy();
          return;
        }
        if (tooLarge || totalBytes > MAX_WEBHOOK_BODY_BYTES) {
          tooLarge = true;
          chunks.length = 0;
          return;
        }
        chunks.push(buf);
      }),
    );

    req.on(
      "end",
      AsyncResource.bind(() => {
        if (responded) return;
        if (tooLarge) {
          send413();
          return;
        }
        req.body = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
        next();
      }),
    );

    req.on(
      "error",
      AsyncResource.bind((err: Error) => {
        if (responded) return;
        chunks.length = 0;
        next(err);
      }),
    );
  });

  app.enableShutdownHooks();
  return app;
}

/**
 * D6-4b: secrets for remote runs stay in Control Center. Built only when WORKER_API_CODING_ENABLED is true;
 * config validation already requires the GitHub App ids, key file and the Claude manager.
 */
function buildWorkerRunDeps(options: { config: AppConfig }): WorkerRunDeps | null {
  const coding = options.config.workerApi?.coding;
  if (!coding?.enabled) return null;
  const pem = readWorkerApiPrivateKey(options.config);
  if (pem === null || coding.appId === null) {
    throw new Error("WORKER_API_CODING_ENABLED requires the GitHub App id and private key");
  }
  const github = new GithubHttpClient();
  return {
    tokens: new InstallationTokenProvider({
      installationId: coding.installationId,
      signer: new GithubAppJwtSigner(coding.appId, pem),
      httpClient: github,
    }),
    github,
    installationId: coding.installationId,
  };
}

/** Parses a JSON body up to `maxBytes` (413 above it, 400 on bad JSON) and marks it parsed for later parsers. */
function readLimitedJson(req: Request, res: Response, next: NextFunction, maxBytes: number): void {
  const marked = req as Request & { _body?: boolean };
  if (marked._body) {
    next();
    return;
  }
  const type = req.headers["content-type"];
  if (typeof type !== "string" || !/^application\/json\b/i.test(type)) {
    next();
    return;
  }
  const declared = req.headers["content-length"];
  if (typeof declared === "string" && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    res.setHeader("Connection", "close");
    res.status(413).json({ statusCode: 413, message: "payload_too_large" });
    req.destroy();
    return;
  }
  marked._body = true;
  const chunks: Buffer[] = [];
  let total = 0;
  let done = false;
  req.on(
    "data",
    AsyncResource.bind((chunk: Buffer | string) => {
      if (done) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        done = true;
        chunks.length = 0;
        res.setHeader("Connection", "close");
        res.status(413).json({ statusCode: 413, message: "payload_too_large" });
        req.destroy();
        return;
      }
      chunks.push(buf);
    }),
  );
  req.on(
    "end",
    AsyncResource.bind(() => {
      if (done) return;
      done = true;
      try {
        req.body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      } catch {
        res.status(400).json({ statusCode: 400, message: "invalid_json" });
        return;
      }
      next();
    }),
  );
  req.on(
    "error",
    AsyncResource.bind(() => {
      done = true;
    }),
  );
}
