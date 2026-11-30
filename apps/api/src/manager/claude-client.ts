import Anthropic from "@anthropic-ai/sdk";

export interface ClaudeMessageCreateParams {
  model: string;
  max_tokens: number;
  system: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  output_config?: {
    effort?: "low" | "medium" | "high" | "xhigh" | "max" | null;
    format?: {
      type: "json_schema";
      schema: Record<string, unknown>;
    } | null;
  };
  betas?: string[];
  fallbacks?: "default" | any[];
}

export interface ClaudeMessageResponse {
  id?: string;
  model: string;
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  stop_reason: string | null;
  stop_details?: { category?: string | null; [key: string]: unknown } | null;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  };
}

export interface ClaudeClientInterface {
  createMessage(params: ClaudeMessageCreateParams): Promise<ClaudeMessageResponse>;
}

export class RealClaudeClient implements ClaudeClientInterface {
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async createMessage(params: ClaudeMessageCreateParams): Promise<ClaudeMessageResponse> {
    const res = await this.client.beta.messages.create({
      model: params.model,
      max_tokens: params.max_tokens,
      system: params.system,
      messages: params.messages,
      output_config: params.output_config as any,
      betas: params.betas as any,
      fallbacks: params.fallbacks as any,
    });

    return {
      id: res.id,
      model: res.model,
      content: res.content as unknown as Array<{ type: string; text?: string; [key: string]: unknown }>,
      stop_reason: res.stop_reason,
      stop_details: res.stop_details ? { category: res.stop_details.category } : null,
      usage: {
        input_tokens: res.usage.input_tokens,
        output_tokens: res.usage.output_tokens,
        cache_read_input_tokens: (res.usage as any).cache_read_input_tokens ?? null,
        cache_creation_input_tokens: (res.usage as any).cache_creation_input_tokens ?? null,
      },
    };
  }
}
