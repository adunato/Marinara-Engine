import { generationParametersSchema } from "@marinara-engine/shared";

import type { ChatCompletionResult, ChatMessage, ChatOptions, LLMUsage } from "./base-provider.js";
import { BaseLLMProvider } from "./base-provider.js";

const ASSISTANT_REASONING_PREFILL_PROVIDERS = new Set([
  "openai",
  "openrouter",
  "nanogpt",
  "xai",
  "mistral",
  "cohere",
  "arli",
  "custom",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isUnsafeCustomParameterKey(key: string): boolean {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}

function cloneCustomParameterValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneCustomParameterValue);
  if (isPlainRecord(value)) return mergeCustomParameters({}, value);
  return value;
}

function mergeCustomParameters(
  base: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base ?? {})) {
    if (!isUnsafeCustomParameterKey(key) && value !== undefined) merged[key] = cloneCustomParameterValue(value);
  }
  for (const [key, value] of Object.entries(next ?? {})) {
    if (isUnsafeCustomParameterKey(key) || value === undefined) continue;
    const current = merged[key];
    merged[key] =
      isPlainRecord(current) && isPlainRecord(value)
        ? mergeCustomParameters(current, value)
        : cloneCustomParameterValue(value);
  }
  return merged;
}

export function parseConnectionCustomParameters(defaultParameters: unknown): Record<string, unknown> {
  let parsed = defaultParameters;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {};
    }
  }
  if (!isPlainRecord(parsed) || !Object.prototype.hasOwnProperty.call(parsed, "customParameters")) return {};
  const result = generationParametersSchema.shape.customParameters.safeParse(parsed.customParameters);
  return result.success ? mergeCustomParameters({}, result.data) : {};
}

export type ConnectionPrefillSettings = {
  applyToAllLlmCalls: boolean;
  assistantPrefill: string;
  assistantReasoningPrefill: string;
};

function parseDefaultParametersRoot(defaultParameters: unknown): Record<string, unknown> {
  let parsed = defaultParameters;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {};
    }
  }
  return isPlainRecord(parsed) ? parsed : {};
}

export function parseConnectionPrefillSettings(defaultParameters: unknown): ConnectionPrefillSettings {
  const parsed = parseDefaultParametersRoot(defaultParameters);
  return {
    applyToAllLlmCalls: parsed.applyToAllLlmCalls === true,
    assistantPrefill: typeof parsed.assistantPrefill === "string" ? parsed.assistantPrefill : "",
    assistantReasoningPrefill:
      typeof parsed.assistantReasoningPrefill === "string" ? parsed.assistantReasoningPrefill : "",
  };
}

function hasMatchingPrefillMessage(
  messages: ChatMessage[],
  assistantPrefill: string,
  assistantReasoningPrefill: string,
  includeReasoning: boolean,
): boolean {
  const expectedContent = assistantPrefill.trimEnd();
  const expectedReasoning = assistantReasoningPrefill.trimEnd();
  const finalMessage = messages.at(-1);
  if (!finalMessage || finalMessage.role !== "assistant" || finalMessage.content !== expectedContent) return false;
  const metadata = finalMessage.providerMetadata;
  if (!expectedReasoning) return true;
  return includeReasoning && metadata?.partial === true && metadata.reasoning_content === expectedReasoning;
}

class ConnectionDefaultProvider extends BaseLLMProvider {
  constructor(
    private readonly provider: BaseLLMProvider,
    private readonly defaultCustomParameters: Record<string, unknown>,
    private readonly prefillSettings: ConnectionPrefillSettings,
    private readonly providerType: string,
  ) {
    // This facade delegates all I/O; keep connection credentials confined to the wrapped provider.
    super("", "", provider.maxContextValue ?? undefined, null, provider.maxTokensOverrideValue);
  }

  private withDefaults(options: ChatOptions): ChatOptions {
    return {
      ...options,
      customParameters: mergeCustomParameters(this.defaultCustomParameters, options.customParameters),
    };
  }

  private withPrefill(messages: ChatMessage[]): ChatMessage[] {
    if (!this.prefillSettings.applyToAllLlmCalls) return messages;
    const assistantPrefill = this.prefillSettings.assistantPrefill.trimEnd();
    const assistantReasoningPrefill = this.prefillSettings.assistantReasoningPrefill.trimEnd();
    const supportsReasoning = ASSISTANT_REASONING_PREFILL_PROVIDERS.has(this.providerType.toLowerCase());
    const shouldAppendVisible = !!assistantPrefill.trim();
    const shouldAppendReasoning = supportsReasoning && !!assistantReasoningPrefill.trim();
    if (!shouldAppendVisible && !shouldAppendReasoning) return messages;
    if (
      hasMatchingPrefillMessage(
        messages,
        shouldAppendVisible ? assistantPrefill : "",
        shouldAppendReasoning ? assistantReasoningPrefill : "",
        supportsReasoning,
      )
    ) {
      return messages;
    }
    return [
      ...messages,
      {
        role: "assistant",
        content: shouldAppendVisible ? assistantPrefill : "",
        ...(shouldAppendReasoning
          ? {
              providerMetadata: {
                reasoning_content: assistantReasoningPrefill,
                partial: true,
              },
            }
          : {}),
      },
    ];
  }

  async *chat(messages: ChatMessage[], options: ChatOptions): AsyncGenerator<string, LLMUsage | void, unknown> {
    return yield* this.provider.chat(this.withPrefill(messages), this.withDefaults(options));
  }

  override chatComplete(messages: ChatMessage[], options: ChatOptions): Promise<ChatCompletionResult> {
    return this.provider.chatComplete(this.withPrefill(messages), this.withDefaults(options));
  }

  override embed(texts: string[], model: string, signal?: AbortSignal): Promise<number[][]> {
    return this.provider.embed(texts, model, signal);
  }
}

/** Bind connection-scoped Custom Parameters to every text generation made through this provider. */
export function withConnectionDefaultParameters(
  provider: BaseLLMProvider,
  defaultParameters: unknown,
  providerType = "custom",
): BaseLLMProvider {
  let parsed = defaultParameters;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      parsed = null;
    }
  }
  const headers = generationParametersSchema.shape.customHeaders.safeParse(
    isPlainRecord(parsed) ? parsed.customHeaders : undefined,
  );
  provider.setCustomRequestHeaders(headers.success ? (headers.data ?? {}) : {});
  const customParameters = parseConnectionCustomParameters(defaultParameters);
  const prefillSettings = parseConnectionPrefillSettings(defaultParameters);
  return Object.keys(customParameters).length > 0 || prefillSettings.applyToAllLlmCalls
    ? new ConnectionDefaultProvider(provider, customParameters, prefillSettings, providerType)
    : provider;
}
