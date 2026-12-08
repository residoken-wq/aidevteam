import { describe, expect, it } from "vitest";
import {
  AgyInitEventSchema,
  AgyResultEventSchema,
  AgyStepUpdateEventSchema,
  AgyStreamEventSchema,
} from "./agy";

describe("agy stream event contracts", () => {
  const validInit = {
    event: "init",
    conversation_id: "conv-0001",
    init: {
      model: "gemini-4-hydrogen",
      cwd: "/work/example",
      tools: ["read_file", "edit_file"],
      permission_mode: "always-proceed",
    },
  };

  const validStep = {
    event: "step_update",
    step_update: {
      conversation_id: "conv-0001",
      step_index: 0,
      state: "DONE",
      step_type: "agent_response",
    },
  };

  const validResult = {
    event: "result",
    result: {
      conversation_id: "conv-0001",
      status: "SUCCESS",
      response: "Completed task.",
      duration_seconds: 1.5,
      num_turns: 3,
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        thinking_tokens: 10,
        cache_read_tokens: 20,
        total_tokens: 180,
      },
    },
  };

  it("parses valid init, step_update, and result events", () => {
    expect(AgyInitEventSchema.parse(validInit)).toEqual(validInit);
    expect(AgyStepUpdateEventSchema.parse(validStep)).toEqual(validStep);
    expect(AgyResultEventSchema.parse(validResult)).toEqual(validResult);
    expect(AgyStreamEventSchema.parse(validInit)).toEqual(validInit);
    expect(AgyStreamEventSchema.parse(validStep)).toEqual(validStep);
    expect(AgyStreamEventSchema.parse(validResult)).toEqual(validResult);
  });

  it("allows passthrough on init.tools object items and step_update child object only", () => {
    const initWithToolObjects = {
      ...validInit,
      init: {
        ...validInit.init,
        tools: ["read_file", { name: "run_command", version: 2 }],
      },
    };
    expect(AgyInitEventSchema.parse(initWithToolObjects)).toEqual(initWithToolObjects);

    const stepWithExtraChildFields = {
      event: "step_update",
      step_update: {
        ...validStep.step_update,
        tool_name: "read_file",
        metadata: { ok: true },
      },
    };
    expect(AgyStepUpdateEventSchema.parse(stepWithExtraChildFields)).toEqual(stepWithExtraChildFields);
  });

  it("rejects extra fields at root of all events, in init payload, and in result/usage", () => {
    expect(AgyStreamEventSchema.safeParse({ ...validInit, extra: true }).success).toBe(false);
    expect(AgyStreamEventSchema.safeParse({ ...validStep, extra: true }).success).toBe(false);
    expect(AgyStreamEventSchema.safeParse({ ...validResult, extra: true }).success).toBe(false);
    expect(
      AgyStreamEventSchema.safeParse({
        ...validInit,
        init: { ...validInit.init, extra: true },
      }).success,
    ).toBe(false);
    expect(
      AgyStreamEventSchema.safeParse({
        ...validResult,
        result: { ...validResult.result, extra: true },
      }).success,
    ).toBe(false);
    expect(
      AgyStreamEventSchema.safeParse({
        ...validResult,
        result: {
          ...validResult.result,
          usage: { ...validResult.result.usage, extra: 1 },
        },
      }).success,
    ).toBe(false);
  });

  it("rejects negative or non-integer usage counts and negative duration_seconds", () => {
    expect(
      AgyResultEventSchema.safeParse({
        ...validResult,
        result: {
          ...validResult.result,
          usage: { ...validResult.result.usage, input_tokens: -1 },
        },
      }).success,
    ).toBe(false);

    expect(
      AgyResultEventSchema.safeParse({
        ...validResult,
        result: {
          ...validResult.result,
          usage: { ...validResult.result.usage, total_tokens: 1.5 },
        },
      }).success,
    ).toBe(false);

    expect(
      AgyResultEventSchema.safeParse({
        ...validResult,
        result: { ...validResult.result, duration_seconds: -0.1 },
      }).success,
    ).toBe(false);
  });

  it("accepts non-SUCCESS result.status so classifyAgyRun handles it as result_not_success", () => {
    const errorResult = {
      ...validResult,
      result: { ...validResult.result, status: "ERROR", response: "" },
    };
    expect(AgyResultEventSchema.parse(errorResult)).toEqual(errorResult);
  });

  it("rejects unknown event types and negative step_index", () => {
    expect(AgyStreamEventSchema.safeParse({ event: "unknown", data: {} }).success).toBe(false);
    expect(
      AgyStepUpdateEventSchema.safeParse({
        event: "step_update",
        step_update: { ...validStep.step_update, step_index: -1 },
      }).success,
    ).toBe(false);
  });

  it("FIX-02: rejects null bytes in agy event string fields while accepting valid Vietnamese response", () => {
    expect(AgyInitEventSchema.safeParse({ ...validInit, conversation_id: "c\u00001" }).success).toBe(false);
    expect(
      AgyInitEventSchema.safeParse({
        ...validInit,
        init: { ...validInit.init, model: "m\u00001" },
      }).success,
    ).toBe(false);
    expect(
      AgyInitEventSchema.safeParse({
        ...validInit,
        init: { ...validInit.init, cwd: "/work/\u0000app" },
      }).success,
    ).toBe(false);
    expect(
      AgyInitEventSchema.safeParse({
        ...validInit,
        init: { ...validInit.init, tools: ["read\u0000file"] },
      }).success,
    ).toBe(false);
    expect(
      AgyInitEventSchema.safeParse({
        ...validInit,
        init: { ...validInit.init, permission_mode: "always\u0000proceed" },
      }).success,
    ).toBe(false);

    expect(
      AgyStepUpdateEventSchema.safeParse({
        event: "step_update",
        step_update: { ...validStep.step_update, state: "DONE\u0000" },
      }).success,
    ).toBe(false);
    expect(
      AgyResultEventSchema.safeParse({
        event: "result",
        result: { ...validResult.result, response: "Kết quả\u0000lỗi" },
      }).success,
    ).toBe(false);
    expect(
      AgyResultEventSchema.safeParse({
        event: "result",
        result: { ...validResult.result, response: "Hoàn tất tác vụ tiếng Việt thành công." },
      }).success,
    ).toBe(true);
  });
});
