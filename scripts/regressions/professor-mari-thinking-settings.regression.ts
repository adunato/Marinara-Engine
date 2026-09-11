// CR051 regression: Professor Mari must preserve the selected connection's
// stored reasoning effort and parameter send map instead of forcing thinking off.
import assert from "node:assert/strict";
import { ProfessorMariWorkspaceService } from "../../packages/server/src/services/professor-mari/workspace-agent.service.js";

const service = new ProfessorMariWorkspaceService({} as never);
const buildOptions = (defaultParameters: Record<string, unknown>) =>
  (
    service as unknown as {
      baseChatOptions: (
        connection: Record<string, unknown>,
        signal: AbortSignal,
        onThinking: (delta: string) => void,
      ) => {
        reasoningEffort?: string;
        enabledParameters?: Record<string, boolean>;
        responseFormat?: { type: string };
      };
    }
  ).baseChatOptions(
    {
      model: "glm-5.3",
      provider: "nanogpt",
      defaultParameters: JSON.stringify(defaultParameters),
      maxContext: 128_000,
      enableCaching: false,
      anthropicExtendedCacheTtl: false,
      cachingAtDepth: 5,
      openrouterProvider: null,
    },
    new AbortController().signal,
    () => {},
  );

const thinkingEnabled = buildOptions({
  reasoningEffort: "high",
  enabledParameters: { reasoningEffort: true },
});
assert.equal(thinkingEnabled.reasoningEffort, "high");
assert.deepEqual(thinkingEnabled.enabledParameters, { reasoningEffort: true });
assert.equal(thinkingEnabled.responseFormat, undefined);

const thinkingDisabled = buildOptions({
  reasoningEffort: "high",
  enabledParameters: { reasoningEffort: false },
});
assert.equal(thinkingDisabled.reasoningEffort, undefined);
assert.deepEqual(thinkingDisabled.enabledParameters, { reasoningEffort: false });

console.log("Professor Mari connection thinking-settings regression passed");
