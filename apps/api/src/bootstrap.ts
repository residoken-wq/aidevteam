import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { NextFunction, Request, Response } from "express";
import { AppModule, type AppOptions } from "./app.module";
import { readGithubChecksPublishPrivateKey, readGithubIssuesPrivateKey } from "./config";
import { RedactingLogger } from "./logger";
import { securityHeadersMiddleware } from "./security-headers";

const MAX_WEBHOOK_BODY_BYTES = 5 * 1024 * 1024;
const MAX_WEBHOOK_DRAIN_BYTES = 16 * 1024 * 1024;

/** Create the HTTP app with baseline hardening. Shared by main.ts and tests. */
export async function createApp(options: AppOptions): Promise<INestApplication> {
  // Read & validate GitHub App key before NestFactory.create so startup errors reject cleanly instead of Nest aborting.
  const githubIssuesPrivateKey =
    options.githubIssuesPrivateKey ?? readGithubIssuesPrivateKey(options.config);
  const githubChecksPrivateKey =
    options.githubChecksPrivateKey ?? readGithubChecksPublishPrivateKey(options.config);
  const logger = new RedactingLogger();
  logger.setLogLevels(["error", "warn", "log"]);
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.forRoot({ ...options, githubIssuesPrivateKey, githubChecksPrivateKey }),
    { logger },
  );
  app.disable("x-powered-by");
  // Only listed proxies (e.g. the NPM server) may supply X-Forwarded-*; default trusts nobody.
  app.set("trust proxy", options.config.trustedProxies.length ? options.config.trustedProxies : false);

  // Attach security headers before every other middleware (including raw webhook and body parsers).
  app.use(securityHeadersMiddleware);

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

    req.on("data", (chunk: Buffer | string) => {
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
    });

    req.on("end", () => {
      if (responded) return;
      if (tooLarge) {
        send413();
        return;
      }
      req.body = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
      next();
    });

    req.on("error", (err: Error) => {
      if (responded) return;
      chunks.length = 0;
      next(err);
    });
  });

  app.enableShutdownHooks();
  return app;
}
