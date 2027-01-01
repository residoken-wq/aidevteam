import { describe, expect, it } from "vitest";
import {
  SUPPORT_ANSWER_QUERY_MAX_CHARS,
  SupportAnswerModelOutputSchema,
  SupportAnswerSuggestRequestSchema,
  SupportAnswerSuggestResponseSchema,
} from "./support-answer";

describe("support-answer contracts (P8-03B)", () => {
  it("validates strict request body { query, locale }", () => {
    const ok = SupportAnswerSuggestRequestSchema.parse({
      query: "  Làm sao đặt lại mật khẩu?  ",
      locale: "vi",
    });
    expect(ok).toEqual({ query: "Làm sao đặt lại mật khẩu?", locale: "vi" });

    expect(() =>
      SupportAnswerSuggestRequestSchema.parse({
        query: "ok",
        locale: "en",
        orgId: "injected",
      }),
    ).toThrow();

    expect(() =>
      SupportAnswerSuggestRequestSchema.parse({
        query: "   ",
        locale: "vi",
      }),
    ).toThrow();

    expect(() =>
      SupportAnswerSuggestRequestSchema.parse({
        query: "a".repeat(SUPPORT_ANSWER_QUERY_MAX_CHARS + 1),
        locale: "vi",
      }),
    ).toThrow();

    expect(() =>
      SupportAnswerSuggestRequestSchema.parse({
        query: "ok",
        locale: "fr",
      }),
    ).toThrow();
  });

  it("validates model output and API response discriminated union", () => {
    const modelOut = SupportAnswerModelOutputSchema.parse({
      answer: "Vào Cài đặt để đặt lại mật khẩu.",
      citations: ["auth-reset"],
      insufficient: false,
    });
    expect(modelOut.insufficient).toBe(false);

    const noSrc = SupportAnswerSuggestResponseSchema.parse({ status: "no_source" });
    expect(noSrc.status).toBe("no_source");

    const suggested = SupportAnswerSuggestResponseSchema.parse({
      status: "suggested",
      answer: "Vào Cài đặt để đặt lại mật khẩu.",
      citations: [
        {
          doc_key: "auth-reset",
          revision: 2,
          title: "Đặt lại mật khẩu",
          content_sha256: "a".repeat(64),
        },
      ],
      requiresHuman: true,
    });
    expect(suggested.status).toBe("suggested");

    expect(() =>
      SupportAnswerSuggestResponseSchema.parse({
        status: "suggested",
        answer: "ok",
        citations: [],
        requiresHuman: true,
      }),
    ).toThrow();
  });
});
