import assert from "node:assert/strict";

import { shouldStreamCharacterBriefingToolRound } from "../../packages/server/src/services/character-briefing.service.js";
import {
  ConnectionFallbackProvider,
  type FallbackConnection,
} from "../../packages/server/src/services/llm/connection-fallback-provider.js";
import {
  BaseLLMProvider,
  type ChatCompletionResult,
  type ChatMessage,
  type ChatOptions,
} from "../../packages/server/src/services/llm/base-provider.js";

assert.equal(shouldStreamCharacterBriefingToolRound("nanogpt", true), true);
assert.equal(shouldStreamCharacterBriefingToolRound("NanoGPT", true), true);
assert.equal(shouldStreamCharacterBriefingToolRound(" nanogpt ", true), true);
assert.equal(shouldStreamCharacterBriefingToolRound("nanogpt", false), false);
assert.equal(shouldStreamCharacterBriefingToolRound("openai", true), false);
assert.equal(shouldStreamCharacterBriefingToolRound(undefined, true), false);

const tool = {
  type: "function" as const,
  function: { name: "search_character_daily_memories", description: "Search memories", parameters: {} },
};

class FakeProvider extends BaseLLMProvider {
  readonly calls: ChatOptions[] = [];

  constructor(private readonly result: ChatCompletionResult | Error) {
    super("", "");
  }

  async *chat(_messages: ChatMessage[], _options: ChatOptions): AsyncGenerator<string, void, unknown> {
    return;
  }

  override async chatComplete(_messages: ChatMessage[], options: ChatOptions): Promise<ChatCompletionResult> {
    this.calls.push(options);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

const fallbackConnection = (provider: string): FallbackConnection => ({
  id: `fallback-${provider}`,
  provider,
  baseUrl: "https://example.test",
  apiKey: "test",
  model: "fallback-model",
});

function createFallbackProvider(
  primary: FakeProvider,
  fallback: FakeProvider,
  primaryProviderType: string,
  fallbackProviderType: string,
): ConnectionFallbackProvider {
  return new ConnectionFallbackProvider(
    primary,
    fallback,
    fallbackConnection(fallbackProviderType),
    "agents",
    async () => {},
    undefined,
    undefined,
    true,
    true,
    primaryProviderType,
    "nanogpt",
  );
}

const toolRound = { model: "briefing-model", stream: true, tools: [tool] } satisfies ChatOptions;
const finalRound = { model: "briefing-model", stream: false } satisfies ChatOptions;
const success: ChatCompletionResult = { content: "primary", toolCalls: [], finishReason: "stop" };
const fallbackSuccess: ChatCompletionResult = { content: "fallback", toolCalls: [], finishReason: "stop" };

const nanoPrimary = new FakeProvider(success);
const openAiFallback = new FakeProvider(fallbackSuccess);
const nanoPrimaryProvider = createFallbackProvider(nanoPrimary, openAiFallback, "nanogpt", "openai");
assert.equal((await nanoPrimaryProvider.chatComplete([], toolRound)).content, "primary");
assert.equal(nanoPrimary.calls[0]?.stream, true, "NanoGPT primary keeps streaming for tool rounds");

const openAiPrimary = new FakeProvider(success);
const openAiFallbackForOpenAi = new FakeProvider(fallbackSuccess);
const openAiPrimaryProvider = createFallbackProvider(openAiPrimary, openAiFallbackForOpenAi, "openai", "openai");
await openAiPrimaryProvider.chatComplete([], toolRound);
assert.equal(openAiPrimary.calls[0]?.stream, false, "non-NanoGPT primary remains non-streaming");

const failingNanoPrimary = new FakeProvider(new Error("primary unavailable"));
const nonNanoFallback = new FakeProvider(fallbackSuccess);
const nonNanoFallbackProvider = createFallbackProvider(failingNanoPrimary, nonNanoFallback, "nanogpt", "openai");
assert.deepEqual(await nonNanoFallbackProvider.chatComplete([], toolRound), fallbackSuccess);
assert.equal(failingNanoPrimary.calls[0]?.stream, true);
assert.equal(nonNanoFallback.calls[0]?.stream, false, "non-NanoGPT fallback must not receive NanoGPT streaming");

const failingOpenAiPrimary = new FakeProvider(new Error("primary unavailable"));
const nanoFallback = new FakeProvider(fallbackSuccess);
const nanoFallbackProvider = createFallbackProvider(failingOpenAiPrimary, nanoFallback, "openai", "nanogpt");
assert.deepEqual(await nanoFallbackProvider.chatComplete([], toolRound), fallbackSuccess);
assert.equal(nanoFallback.calls[0]?.stream, true, "NanoGPT fallback must receive streaming for tool rounds");

const finalPrimary = new FakeProvider(success);
const finalFallback = new FakeProvider(fallbackSuccess);
const finalProvider = createFallbackProvider(finalPrimary, finalFallback, "nanogpt", "openai");
await finalProvider.chatComplete([], finalRound);
assert.equal(finalPrimary.calls[0]?.stream, false, "final no-tools JSON round remains non-streaming");

console.info("Character Briefing NanoGPT streaming regressions passed.");
