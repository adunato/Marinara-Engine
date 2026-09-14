import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isAgentManifestAvailableInChatMode } from "../../packages/shared/src/constants/chat-mode-agent-policy.js";

const legacyLorebookKeeperManifest = {
  id: "lorebook-keeper",
  execution: "pipeline" as const,
  modeAllowlist: ["roleplay", "game"] as const,
};

assert.equal(
  isAgentManifestAvailableInChatMode("conversation", legacyLorebookKeeperManifest),
  true,
  "Conversation must accept legacy Roleplay/Game Lorebook Keeper manifests",
);
assert.equal(isAgentManifestAvailableInChatMode("roleplay", legacyLorebookKeeperManifest), true);
assert.equal(
  isAgentManifestAvailableInChatMode("game", legacyLorebookKeeperManifest),
  false,
  "Game must retain its separate session-end Lorebook Keeper path",
);

const catalogSource = readFileSync(
  new URL("../../packages/client/src/components/agents/AgentCatalogView.tsx", import.meta.url),
  "utf8",
);
assert.match(
  catalogSource,
  /"lorebook-keeper":\s*\["conversation",\s*"roleplay",\s*"game"\]/u,
  "The agent catalog must advertise Lorebook Keeper for Conversation",
);

const registrySource = readFileSync(
  new URL(
    "../../packages/server/src/services/capability-packages/capability-agent-registry.service.ts",
    import.meta.url,
  ),
  "utf8",
);
assert.match(
  registrySource,
  /definition\.id !== "expression" && definition\.id !== "lorebook-keeper"[\s\S]*modeAllowlist: \[\.\.\.\(definition\.modeAllowlist \?\? \[\]\), "conversation"/u,
  "The host registry must normalize older Lorebook Keeper package metadata",
);

const officialKnowledgeSource = readFileSync(
  new URL("../../packages/server/src/services/professor-mari/official-agent-knowledge.ts", import.meta.url),
  "utf8",
);
assert.match(
  officialKnowledgeSource,
  /id: "lorebook-keeper"[\s\S]*?modes: "Conversation, Roleplay, and Game"/u,
  "Professor Mari must describe Lorebook Keeper as available in Conversation",
);

console.log("Conversation Lorebook Keeper exposure regressions passed.");
