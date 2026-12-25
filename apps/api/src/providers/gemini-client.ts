import { GoogleGenAI } from "@google/genai";

/**
 * GEM-1: the minimal Gemini call the coding adapter needs, kept behind an interface so tests use a fake client
 * and never reach the network. Field names on the SDK side are taken from `@google/genai` 3.12.0
 * (`dist/node/node.d.ts`: `Models.generateContent`, `GenerateContentConfig`, `GenerateContentResponse`,
 * `GenerateContentResponseUsageMetadata`).
 */
export interface GeminiGenerateRequest {
  model: string;
  /** System instruction; never contains task data. */
  systemInstruction: string;
  /** The single user turn: the escaped task data wrapped in `<untrusted_task_data>`. */
  userContent: string;
  /** JSON Schema for the response (Gemini `responseJsonSchema`, with `responseMimeType: application/json`). */
  responseJsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface GeminiUsage {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
}

export interface GeminiGenerateResponse {
  /** Concatenated text of the first candidate (SDK `GenerateContentResponse.text`). */
  text?: string;
  responseId?: string;
  modelVersion?: string;
  /** First candidate's `finishReason` (e.g. `STOP`, `MAX_TOKENS`, `SAFETY`). */
  finishReason?: string;
  /** `promptFeedback.blockReason` when the prompt itself was blocked. */
  blockReason?: string;
  usage?: GeminiUsage;
}

export interface GeminiClientInterface {
  generateContent(request: GeminiGenerateRequest): Promise<GeminiGenerateResponse>;
}

/** Wraps the official SDK. One instance per resolved key; the key is never logged or returned. */
export class RealGeminiClient implements GeminiClientInterface {
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    // Gemini Developer API with the org's own key; `vertexai: false` so no ambient Google Cloud credentials are used.
    this.ai = new GoogleGenAI({ apiKey, vertexai: false });
  }

  async generateContent(request: GeminiGenerateRequest): Promise<GeminiGenerateResponse> {
    const response = await this.ai.models.generateContent({
      model: request.model,
      contents: [{ role: "user", parts: [{ text: request.userContent }] }],
      config: {
        systemInstruction: request.systemInstruction,
        responseMimeType: "application/json",
        responseJsonSchema: request.responseJsonSchema,
        maxOutputTokens: request.maxOutputTokens,
        candidateCount: 1,
      },
    });
    const usage = response.usageMetadata;
    return {
      text: response.text,
      responseId: response.responseId,
      modelVersion: response.modelVersion,
      finishReason: response.candidates?.[0]?.finishReason,
      blockReason: response.promptFeedback?.blockReason,
      usage: usage
        ? {
            promptTokenCount: usage.promptTokenCount,
            candidatesTokenCount: usage.candidatesTokenCount,
            thoughtsTokenCount: usage.thoughtsTokenCount,
            cachedContentTokenCount: usage.cachedContentTokenCount,
          }
        : undefined,
    };
  }
}
