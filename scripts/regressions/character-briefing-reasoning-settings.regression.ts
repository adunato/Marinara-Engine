import assert from "node:assert/strict";

import { resolveStoredChatOptions } from "../../packages/server/src/services/generation/generation-parameters.js";
import { buildCharacterBriefingRoundOptions } from "../../packages/server/src/services/character-briefing.service.js";
import { applyGlmThinkingParameters } from "../../packages/server/src/services/llm/providers/glm-request-compat.js";

const connection = {
  model: "z-ai/glm-5.3-flash-uncensored",
  providerType: "nanogpt",
};
const storedOptions = resolveStoredChatOptions(
  JSON.stringify({ reasoningEffort: "high", customParameters: { enable_thinking: true } }),
  "nanogpt",
  connection.model,
);

const toolRound = buildCharacterBriefingRoundOptions(
  { ...connection, reasoningEffort: storedOptions.reasoningEffort },
  0,
);
assert.equal(toolRound.stream, true);
assert.equal(toolRound.reasoningEffort, "high");
assert.equal(toolRound.tools?.length, 1);
assert.equal(toolRound.responseFormat, undefined);

const finalRound = buildCharacterBriefingRoundOptions(
  { ...connection, reasoningEffort: storedOptions.reasoningEffort },
  3,
);
assert.equal(finalRound.stream, false);
assert.equal(finalRound.reasoningEffort, "high");
assert.equal(finalRound.tools, undefined);
assert.deepEqual(finalRound.responseFormat, { type: "json_object" });

const withoutReasoning = buildCharacterBriefingRoundOptions(connection, 0);
assert.equal(Object.prototype.hasOwnProperty.call(withoutReasoning, "reasoningEffort"), false);
assert.equal(withoutReasoning.stream, true);
assert.equal(withoutReasoning.tools?.length, 1);
assert.equal(withoutReasoning.responseFormat, undefined);

const glmBody: Record<string, unknown> = {};
assert.equal(
  applyGlmThinkingParameters(glmBody, {
    model: connection.model,
    baseUrl: "https://nano-gpt.com/v1",
    providerKind: connection.providerType,
    reasoningEffort: toolRound.reasoningEffort,
  }),
  true,
);
assert.equal(glmBody.enable_thinking, true);

console.info("Character Briefing connection reasoning-settings regression passed.");
