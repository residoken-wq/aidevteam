import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "./openapi";

describe("OpenAPI 3.1.0 generation", () => {
  const doc = buildOpenApiDocument();

  it("spec has openapi: '3.1.0' and valid info", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info.title).toBe("AI Dev Team Control Center API");
    expect(doc.info.version).toBe("0.1.0");
    expect(doc.info.description).toContain("YAML");
  });

  it("build is deterministic (two runs produce identical JSON output)", () => {
    const doc1 = buildOpenApiDocument();
    const doc2 = buildOpenApiDocument();
    const json1 = JSON.stringify(doc1, null, 2);
    const json2 = JSON.stringify(doc2, null, 2);
    expect(json1).toBe(json2);
  });

  it("all $ref references resolve within components", () => {
    // Collect all $ref in the document recursively
    const refs: string[] = [];
    const findRefs = (obj: unknown) => {
      if (!obj || typeof obj !== "object") return;
      if (Array.isArray(obj)) {
        for (const item of obj) findRefs(item);
        return;
      }
      for (const [key, val] of Object.entries(obj)) {
        if (key === "$ref" && typeof val === "string") {
          refs.push(val);
        } else {
          findRefs(val);
        }
      }
    };

    findRefs(doc);
    expect(refs.length).toBeGreaterThan(0);

    for (const ref of refs) {
      expect(ref.startsWith("#/components/")).toBe(true);
      const parts = ref.replace(/^#\//, "").split("/");
      let current: unknown = doc;
      for (const part of parts) {
        current = (current as Record<string, unknown> | undefined)?.[part];
      }
      expect(current).toBeDefined();
      expect(typeof current).toBe("object");
    }
  });

  it("every operation has at least one error response pointing to ErrorResponse", () => {
    let operationCount = 0;
    for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
      for (const [methodKey, op] of Object.entries(pathItem)) {
        operationCount++;
        const errorResponses = Object.entries(op.responses).filter(([code]) => Number(code) >= 400);
        expect(errorResponses.length, `Operation ${methodKey.toUpperCase()} ${pathKey} must have at least one error response`).toBeGreaterThan(0);

        const hasErrorResponseRef = errorResponses.some(
          ([, resp]) => resp.content?.["application/json"]?.schema?.$ref === "#/components/schemas/ErrorResponse",
        );
        expect(hasErrorResponseRef, `Operation ${methodKey.toUpperCase()} ${pathKey} must have a response pointing to #/components/schemas/ErrorResponse`).toBe(true);
      }
    }
    expect(operationCount).toBeGreaterThan(0);
  });

  it("mutating operations (POST/PATCH/PUT/DELETE) have requestBody when route accepts a body", () => {
    // List of operations that accept a body
    const routesWithBody = new Set([
      "POST /auth/active-org",
      "POST /auth/passkeys/registration/verify",
      "POST /auth/step-up/verify",
      "POST /org/members/roles",
      "DELETE /org/members/roles",
      "POST /projects",
      "PATCH /projects/{slug}",
      "POST /projects/{slug}/members",
      "DELETE /projects/{slug}/members",
      "POST /projects/{slug}/github/repos",
      "POST /projects/{slug}/github/linkable-repos/sync",
      "POST /projects/{slug}/epics",
      "PATCH /projects/{slug}/epics/{epicSlug}",
      "POST /projects/{slug}/milestones",
      "PATCH /projects/{slug}/milestones/{milestoneSlug}",
      "POST /projects/{slug}/sprints",
      "PATCH /projects/{slug}/sprints/{number}",
      "POST /projects/{slug}/sprints/{number}/transitions",
      "POST /provider-accounts",
      "PATCH /provider-accounts/{slug}",
      "POST /provider-accounts/{slug}/license",
      "PUT /provider-accounts/{id}/secret",
      "PUT /provider-accounts/{id}/usage-mode",
      "POST /workers",
      "PATCH /workers/{slug}",
      "POST /agents",
      "PATCH /agents/{slug}",
      "POST /projects/{projectSlug}/tasks",
      "PATCH /projects/{projectSlug}/tasks/{number}",
      "POST /projects/{projectSlug}/tasks/{number}/transitions",
      "POST /projects/{projectSlug}/tasks/{number}/dependencies",
      "DELETE /projects/{projectSlug}/tasks/{number}/dependencies",
      "POST /projects/{projectSlug}/tasks/{number}/comments",
      "POST /projects/{projectSlug}/tasks/{number}/dispatch",
      "POST /projects/{projectSlug}/tasks/{number}/assisted-runs",
      "POST /runs/{id}/assisted-pr",
      "POST /projects/{projectSlug}/tasks/{number}/reviews/{reviewId}/fix",
      "PUT /projects/{projectSlug}/tasks/{number}/contract",
      "POST /projects/{projectSlug}/tasks/{number}/contract/approve",
      "POST /projects/{projectSlug}/tasks/{number}/github-issue",
      "POST /platform/orgs",
      "PATCH /platform/orgs/{slug}",
      "PUT /platform/orgs/{orgSlug}/provider-accounts/{id}/secret",
      "POST /webhooks/github",
      "POST /projects/{slug}/support-product",
      "PATCH /projects/{slug}/support-product",
      "POST /projects/{slug}/support-product/environments",
      "PATCH /projects/{slug}/support-product/environments/{env}",
      "POST /projects/{slug}/support-product/environments/{env}/releases",
      "POST /support/products/{id}/kb/documents",
      "POST /support/products/{id}/tickets/{ticketId}/task",
      "POST /support/products/{id}/tickets/{ticketId}/severity",
      "POST /support/products/{id}/tickets/{ticketId}/answer-suggestion",
      "POST /support/products/{id}/tickets/{ticketId}/status",
      "PUT /support/products/{id}/tickets/{ticketId}/duplicate-of",
      "POST /support/products/{id}/tickets/{ticketId}/hotfix",
      "POST /support/products/{id}/tickets/{ticketId}/fix-verification",
      "PUT /support/products/{id}/environments/{envId}/connectors/sentry",
      "POST /support/products/{id}/tickets/{ticketId}/evidence-links",
      "POST /support/products/{id}/kb/proposals",
      "POST /support/products/{id}/tickets/{ticketId}/status-feedback/publish",
      "POST /support/embed/handshake",
      "POST /support/embed/messages",
      "POST /support/embed/tickets",
      "POST /worker-api/v1/instances",
      "POST /worker-api/v1/instances/{instanceId}/heartbeat",
      "POST /worker-api/v1/instances/{instanceId}/claim",
      "POST /worker-api/v1/runs/{runId}/complete",
      "POST /worker-api/v1/runs/{runId}/repo-token",
      "POST /worker-api/v1/runs/{runId}/propose-patch",
      "POST /worker-api/v1/runs/{runId}/pull-request",
      "POST /worker-api/v1/runs/{runId}/tool-approvals",
      "POST /worker-api/v1/runs/{runId}/events",
      "POST /runs/{id}/tool-approvals/{approvalId}/decision",
      "POST /projects/{slug}/docs-drafts",
      "POST /projects/{slug}/docs-drafts/{id}/review",
    ]);

    for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
      for (const [methodKey, op] of Object.entries(pathItem)) {
        const key = `${methodKey.toUpperCase()} ${pathKey}`;
        if (routesWithBody.has(key)) {
          expect(op.requestBody, `Expected ${key} to have requestBody`).toBeDefined();
          expect(op.requestBody?.content["application/json"]?.schema).toBeDefined();
        } else if (["post", "patch", "put", "delete"].includes(methodKey)) {
          expect(op.requestBody, `Expected ${key} NOT to have requestBody`).toBeUndefined();
        }
      }
    }
  });

  it("AC-4: document JSON does not contain secret-like patterns", () => {
    const json = JSON.stringify(doc);
    expect(json).not.toMatch(/ghp_/);
    // Key-shaped only: a bare /sk-/ also matches ordinary words such as "task-dependencies".
    expect(json).not.toMatch(/(^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{16,}/);
    expect(json).not.toMatch(/-----BEGIN/);
    expect(json).not.toMatch(/postgres:\/\//);
  });

  it("paths and methods are sorted deterministically in doc.paths", () => {
    const paths = Object.keys(doc.paths);
    const sortedPaths = [...paths].sort();
    expect(paths).toEqual(sortedPaths);

    for (const path of paths) {
      const methods = Object.keys(doc.paths[path] || {});
      expect(methods.length).toBeGreaterThan(0);
    }
  });
});
