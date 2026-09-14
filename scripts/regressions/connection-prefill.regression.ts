import assert from "node:assert/strict";

import {
  BaseLLMProvider,
  type ChatCompletionResult,
  type ChatMessage,
  type ChatOptions,
} from "../../packages/server/src/services/llm/base-provider.js";
import {
  summarizeConnectionPrefillDiagnostics,
  withConnectionDefaultParameters,
} from "../../packages/server/src/services/llm/connection-default-provider.js";
import {
  toTraceMessage,
  traceInputMessageMetadata,
} from "../../packages/server/src/services/llm/phoenix-tracing-provider.js";

class CaptureProvider extends BaseLLMProvider {
  lastMessages: ChatMessage[] = [];
  embedCalls = 0;

  async *chat(messages: ChatMessage[], _options: ChatOptions): AsyncGenerator<string> {
    this.lastMessages = messages;
    yield "ok";
  }

  override async chatComplete(messages: ChatMessage[], _options: ChatOptions): Promise<ChatCompletionResult> {
    this.lastMessages = messages;
    return { content: "ok", toolCalls: [], finishReason: "stop", usage: undefined };
  }

  override async embed(): Promise<number[][]> {
    this.embedCalls += 1;
    return [[1]];
  }
}

const stored = JSON.stringify({
  applyToAllLlmCalls: true,
  assistantPrefill: "  visible start  ",
  assistantReasoningPrefill: "  hidden start  ",
});
const diagnosticSummary = summarizeConnectionPrefillDiagnostics(stored);
assert.deepEqual(diagnosticSummary, {
  defaultParametersPresent: true,
  defaultParameterKeys: ["applyToAllLlmCalls", "assistantPrefill", "assistantReasoningPrefill"],
  applyToAllLlmCalls: true,
  visiblePrefillLength: "  visible start  ".length,
  reasoningPrefillLength: "  hidden start  ".length,
});
assert.equal(JSON.stringify(diagnosticSummary).includes("visible start"), false);
assert.equal(JSON.stringify(diagnosticSummary).includes("hidden start"), false);
const provider = new CaptureProvider();
const wrapped = withConnectionDefaultParameters(provider, stored, "nanogpt");
const original: ChatMessage[] = [{ role: "user", content: "prompt" }];

for await (const _chunk of wrapped.chat(original, { model: "model", stream: true })) {
  // Consume the stream so the provider captures the request.
}
assert.deepEqual(provider.lastMessages, [
  { role: "user", content: "prompt" },
  {
    role: "assistant",
    content: "  visible start",
    providerMetadata: { reasoning_content: "  hidden start", partial: true },
  },
]);
assert.equal(original.length, 1, "injection must not mutate the workflow's message array");
assert.deepEqual(toTraceMessage(provider.lastMessages.at(-1)!), {
  role: "assistant",
  content: "  visible start",
  contents: [{ type: "reasoning", text: "  hidden start" }],
});
assert.deepEqual(traceInputMessageMetadata(provider.lastMessages), {
  "llm.input_messages.1.message.provider_metadata": '{"reasoning_content":"  hidden start","partial":true}',
});

await wrapped.chatComplete(original, { model: "model", stream: false });
assert.equal(provider.lastMessages.length, 2, "chatComplete must receive the same centralized injection");

await wrapped.chatComplete(provider.lastMessages, { model: "model", stream: false });
assert.equal(provider.lastMessages.length, 2, "an already injected prefill must not be duplicated");

const historicalPrefill: ChatMessage[] = [
  { role: "assistant", content: "  visible start" },
  { role: "user", content: "new prompt" },
];
await wrapped.chatComplete(historicalPrefill, { model: "model", stream: false });
assert.equal(provider.lastMessages.length, 3, "a historical matching assistant message must not suppress injection");
assert.deepEqual(provider.lastMessages.at(-1), {
  role: "assistant",
  content: "  visible start",
  providerMetadata: { reasoning_content: "  hidden start", partial: true },
});

const disabledProvider = new CaptureProvider();
const disabled = withConnectionDefaultParameters(
  disabledProvider,
  JSON.stringify({ assistantPrefill: "visible", assistantReasoningPrefill: "hidden" }),
  "nanogpt",
);
await disabled.chatComplete(original, { model: "model", stream: false });
assert.deepEqual(disabledProvider.lastMessages, original, "disabled setting must preserve messages");
assert.deepEqual(
  traceInputMessageMetadata(disabledProvider.lastMessages),
  {},
  "disabled setting must preserve trace metadata",
);

await wrapped.embed(["text"], "embedding-model");
assert.equal(provider.embedCalls, 1, "embedding calls must bypass message injection");

const unsupportedProvider = new CaptureProvider();
const unsupported = withConnectionDefaultParameters(unsupportedProvider, stored, "anthropic");
await unsupported.chatComplete(original, { model: "model", stream: false });
assert.deepEqual(unsupportedProvider.lastMessages.at(-1), {
  role: "assistant",
  content: "  visible start",
});

console.info("Connection prefill regression passed.");
