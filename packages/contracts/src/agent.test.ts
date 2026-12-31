import { describe, expect, it } from "vitest";
import {
  AgentConfigVersionListQuerySchema,
  AgentConfigVersionListResponseSchema,
  AgentConfigVersionSchema,
  AgentCreateSchema,
  AgentModelsResponseSchema,
  AgentUpdateSchema,
} from "./agent";

describe("agent contracts", () => {
  it("accepts a full agent and trims name/title", () => {
    const v = AgentCreateSchema.parse({
      slug: "backend-dev",
      name: " Backend Dev ",
      title: " Engineer ",
      model: "claude-sonnet-x.y",
      providerAccountSlug: "claude-main",
      reportsToSlug: "tech-lead",
    });
    expect(v).toMatchObject({ name: "Backend Dev", title: "Engineer", model: "claude-sonnet-x.y" });
  });

  it.each(["has space", "a;b", "-x", "x".repeat(101), "a$(id)"])("rejects model %j", (model) => {
    expect(AgentCreateSchema.safeParse({ slug: "a-1", name: "A", model }).success).toBe(false);
  });

  it("rejects extra fields such as orgId, promptTemplate or apiKey", () => {
    for (const extra of [{ orgId: "x" }, { promptTemplate: "x" }, { apiKey: "x" }]) {
      expect(AgentCreateSchema.safeParse({ slug: "a-1", name: "A", ...extra }).success).toBe(false);
    }
  });

  it("update needs at least one field, allows clearing references, and refuses slug changes", () => {
    expect(AgentUpdateSchema.safeParse({}).success).toBe(false);
    expect(AgentUpdateSchema.safeParse({ reportsToSlug: null, providerAccountSlug: null, model: null }).success).toBe(true);
    expect(AgentUpdateSchema.safeParse({ slug: "x" }).success).toBe(false);
    expect(AgentUpdateSchema.safeParse({ title: "   " }).success).toBe(false);
  });

  it("P3-05: validates capabilities and maxActiveTasks", () => {
    const valid = AgentCreateSchema.safeParse({
      slug: "dev-1",
      name: "Dev 1",
      capabilities: ["backend", "nodejs"],
      maxActiveTasks: 5,
    });
    expect(valid.success).toBe(true);

    // duplicate capabilities rejected
    const dupes = AgentCreateSchema.safeParse({
      slug: "dev-1",
      name: "Dev 1",
      capabilities: ["backend", "backend"],
    });
    expect(dupes.success).toBe(false);

    // > 20 capabilities rejected
    const tooMany = AgentCreateSchema.safeParse({
      slug: "dev-1",
      name: "Dev 1",
      capabilities: Array.from({ length: 21 }, (_, i) => `cap-${i}`),
    });
    expect(tooMany.success).toBe(false);

    // maxActiveTasks range (1..50)
    expect(AgentCreateSchema.safeParse({ slug: "dev-1", name: "Dev 1", maxActiveTasks: 0 }).success).toBe(false);
    expect(AgentCreateSchema.safeParse({ slug: "dev-1", name: "Dev 1", maxActiveTasks: 51 }).success).toBe(false);
    expect(AgentCreateSchema.safeParse({ slug: "dev-1", name: "Dev 1", maxActiveTasks: 1 }).success).toBe(true);
    expect(AgentCreateSchema.safeParse({ slug: "dev-1", name: "Dev 1", maxActiveTasks: 50 }).success).toBe(true);
  });

  it("FIX-02: rejects null bytes in AgentTitleSchema and accepts valid Vietnamese text", () => {
    expect(AgentCreateSchema.safeParse({ slug: "dev-vn", name: "Trợ lý AI", title: "Kỹ sư\u0000Backend" }).success).toBe(false);
    expect(AgentUpdateSchema.safeParse({ title: "Trưởng nhóm\u0000QA" }).success).toBe(false);

    const parsed = AgentCreateSchema.parse({
      slug: "dev-vn",
      name: "  Trợ lý Phát triển  ",
      title: "  Kỹ sư Phần mềm Cao cấp  ",
      description: "Phụ trách kiểm thử tiếng Việt có dấu",
    });
    expect(parsed.title).toBe("Kỹ sư Phần mềm Cao cấp");
    expect(AgentUpdateSchema.safeParse({ title: "Kiến trúc sư Hệ thống" }).success).toBe(true);
  });

  it("GEM-6: AgentModelsResponseSchema keeps anthropic top-level fields and requires byProvider", () => {
    const anthropicOnly = AgentModelsResponseSchema.parse({
      provider: "anthropic",
      models: ["claude-opus-5-5"],
      defaultModel: "claude-opus-5-5",
      byProvider: [{ provider: "anthropic", models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" }],
    });
    expect(anthropicOnly.byProvider).toHaveLength(1);

    const withGoogleEmpty = AgentModelsResponseSchema.parse({
      provider: "anthropic",
      models: ["claude-opus-5-5"],
      defaultModel: "claude-opus-5-5",
      byProvider: [
        { provider: "anthropic", models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" },
        { provider: "google", models: [], defaultModel: null },
      ],
    });
    expect(withGoogleEmpty.byProvider[1]).toEqual({ provider: "google", models: [], defaultModel: null });

    const withGoogleModels = AgentModelsResponseSchema.parse({
      provider: "anthropic",
      models: ["claude-opus-5-5"],
      defaultModel: "claude-opus-5-5",
      byProvider: [
        { provider: "anthropic", models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" },
        { provider: "google", models: ["gemini-test-model"], defaultModel: null },
      ],
    });
    expect(withGoogleModels.byProvider[1]?.models).toEqual(["gemini-test-model"]);

    expect(
      AgentModelsResponseSchema.safeParse({
        provider: "anthropic",
        models: ["claude-opus-5-5"],
        defaultModel: "claude-opus-5-5",
      }).success,
    ).toBe(false);

    expect(
      AgentModelsResponseSchema.safeParse({
        provider: "anthropic",
        models: ["claude-opus-5-5"],
        defaultModel: "claude-opus-5-5",
        byProvider: [{ provider: "openai", models: ["gpt-x"], defaultModel: null }],
      }).success,
    ).toBe(false);
  });

  it("P2-05B: AgentConfigVersion schemas enforce strict fields, omit secretRef and orgId, and validate pagination", () => {
    const item = {
      id: "a0000000-0000-4000-a000-000000000001",
      version: 2,
      name: "Backend Dev",
      title: "Senior Engineer",
      model: "claude-opus-5-5",
      providerAccountSlug: "claude-main",
      providerAccountName: "Claude Main",
      description: "Works on API",
      capabilities: ["backend", "sql"],
      maxActiveTasks: 5,
      createdAt: "2026-12-31T10:00:00.000Z",
    };
    expect(AgentConfigVersionSchema.parse(item)).toEqual(item);
    expect(AgentConfigVersionSchema.safeParse({ ...item, secretRef: "env:X" }).success).toBe(false);
    expect(AgentConfigVersionSchema.safeParse({ ...item, orgId: "x" }).success).toBe(false);
    expect(AgentConfigVersionSchema.safeParse({ ...item, version: 0 }).success).toBe(false);

    expect(AgentConfigVersionListQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    expect(AgentConfigVersionListQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(AgentConfigVersionListQuerySchema.safeParse({ org_id: "x" }).success).toBe(false);

    expect(AgentConfigVersionListResponseSchema.parse({ items: [item], limit: 50, offset: 0 })).toEqual({
      items: [item],
      limit: 50,
      offset: 0,
    });
  });
});
