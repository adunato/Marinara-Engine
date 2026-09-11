import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAgentManifestAvailableInChatMode } from "../../packages/shared/src/constants/chat-mode-agent-policy.js";

const legacyExpressionManifest = {
  id: "expression",
  execution: "pipeline" as const,
  modeAllowlist: ["roleplay"] as const,
};

assert.equal(
  isAgentManifestAvailableInChatMode("conversation", legacyExpressionManifest),
  true,
  "Conversation must accept legacy Roleplay-only Expression Engine manifests",
);
assert.equal(isAgentManifestAvailableInChatMode("roleplay", legacyExpressionManifest), true);
assert.equal(isAgentManifestAvailableInChatMode("game", legacyExpressionManifest), false);

const drawerSource = readFileSync(
  new URL("../../packages/client/src/components/chat/ChatSettingsDrawer.tsx", import.meta.url),
  "utf8",
);
assert.match(
  drawerSource,
  /availableAgents\.some\(\(agent\) => agent\.id === "expression"\)/u,
  "Conversation settings must expose the installed Expression Engine agent",
);
assert.match(
  drawerSource,
  /setExpressionEnabled\(enabled\)/u,
  "Conversation settings must persist Expression Engine activation",
);
assert.match(
  drawerSource,
  /<ExpressionSetupFields[\s\S]*spriteSubjects=\{agentAddSpriteSubjects\}/u,
  "Conversation settings must retain Expression Engine sprite configuration",
);

const catalogSource = readFileSync(
  new URL("../../packages/client/src/components/agents/AgentCatalogView.tsx", import.meta.url),
  "utf8",
);
assert.match(catalogSource, /expression:\s*\["conversation",\s*"roleplay"\]/u);

const registrySource = readFileSync(
  new URL(
    "../../packages/server/src/services/capability-packages/capability-agent-registry.service.ts",
    import.meta.url,
  ),
  "utf8",
);
assert.match(
  registrySource,
  /definition\.id !== "expression"[\s\S]*modeAllowlist: \[\.\.\.\(definition\.modeAllowlist \?\? \[\]\), "conversation"/u,
  "The host registry must normalize older Expression Engine package metadata",
);

const officialKnowledgeSource = readFileSync(
  new URL("../../packages/server/src/services/professor-mari/official-agent-knowledge.ts", import.meta.url),
  "utf8",
);
assert.match(
  officialKnowledgeSource,
  /id: "expression"[\s\S]*?modes: "Conversation and Roleplay"/u,
  "Professor Mari must describe Expression Engine as available in Conversation",
);

console.log("Conversation Expression Engine exposure regressions passed.");
