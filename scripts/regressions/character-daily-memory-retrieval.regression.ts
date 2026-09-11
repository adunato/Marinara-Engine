import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { CharacterDailyMemory } from "@marinara-engine/shared";
import {
  buildCharacterDailyMemoryConversationQuery,
  buildCharacterDailyMemoryPromptBlock,
  buildCharacterDailyMemoryRoleplayPromptBlock,
  buildCharacterDailyMemoryRoleplayQuery,
  injectCharacterDailyMemoryRoleplayPromptBlock,
  normalizeCharacterDailyMemoryRetrievalSettings,
  rankCharacterDailyMemories,
} from "../../packages/server/src/services/character-daily-memories/retrieval.service.js";

const memory = (id: string, embedding: number[], createdAt = "2026-09-01T00:00:00.000Z"): CharacterDailyMemory => ({
  id,
  characterId: "jace-voss",
  dayId: `day-${id}`,
  runId: `run-${id}`,
  runSourceId: null,
  origin: "manual",
  sourceConversationId: null,
  sourceConversationName: null,
  text: `Memory ${id}`,
  importance: 5,
  embedding,
  embeddingSpaceId: "test-space",
  createdAt,
  updatedAt: createdAt,
});

const normalized = normalizeCharacterDailyMemoryRetrievalSettings({
  enabled: true,
  semanticWeight: Number.NaN,
  importanceWeight: 999,
  recencyWeight: -10,
  minimumRankPercent: Number.POSITIVE_INFINITY,
});
assert.deepEqual(normalized, {
  enabled: true,
  semanticWeight: 50,
  importanceWeight: 100,
  recencyWeight: 0,
  minimumRankPercent: 30,
});

const results = rankCharacterDailyMemories(
  [memory("first", [1, 0]), memory("second", [0.9, 0.1]), memory("third", [0.8, 0.2])],
  [1, 0],
  { enabled: true, semanticWeight: 100, importanceWeight: 0, recencyWeight: 0, minimumRankPercent: 0 },
  new Date("2026-09-04T00:00:00.000Z"),
);
assert.deepEqual(
  results.map(({ id }) => id),
  ["first", "second", "third"],
  "shared ranking returns every record above the policy threshold without a hidden top-10 cap",
);

const thresholdResults = rankCharacterDailyMemories([memory("match", [1, 0]), memory("reject", [0, 1])], [1, 0], {
  enabled: true,
  semanticWeight: 100,
  importanceWeight: 0,
  recencyWeight: 0,
  minimumRankPercent: 80,
});
assert.deepEqual(
  thresholdResults.map(({ id }) => id),
  ["match"],
);

assert.equal(
  buildCharacterDailyMemoryConversationQuery(
    [
      { role: "system", content: "ignore this" },
      { role: "user", content: "older" },
      { role: "assistant", content: "hidden", extra: JSON.stringify({ hiddenFromAI: true }) },
      { role: "user", content: "private", extra: JSON.stringify({ hiddenFromAICharacterIds: ["jace-voss"] }) },
      { role: "narrator", content: "latest" },
    ],
    "jace-voss",
    2,
  ),
  "user: older\nnarrator: latest",
  "Conversation retrieval derives its query from the last N visible messages for the owning character",
);

assert.equal(
  buildCharacterDailyMemoryRoleplayQuery(
    [
      { role: "user", content: "older" },
      { role: "user", content: "hidden", extra: JSON.stringify({ hiddenFromAI: true }) },
      { role: "user", content: "private", extra: JSON.stringify({ hiddenFromAICharacterIds: ["jace-voss"] }) },
      { role: "user", content: "latest visible" },
    ],
    "jace-voss",
  ),
  "latest visible",
  "Roleplay retrieval must use the latest applicable visible user message",
);
assert.equal(
  buildCharacterDailyMemoryRoleplayQuery(
    [{ role: "user", content: "hidden", extra: JSON.stringify({ hiddenFromAI: true }) }],
    "jace-voss",
  ),
  "",
  "Roleplay retrieval must no-op when no applicable user message is visible",
);

const roleplayMemoryText = 'A memory leaf may contain <scenario>tags</scenario> and "quoted" text.';
const roleplayMemoryBlock = buildCharacterDailyMemoryRoleplayPromptBlock([{ text: roleplayMemoryText }]);
assert.match(roleplayMemoryBlock, /<character_daily_memories>/u);
assert.match(roleplayMemoryBlock, new RegExp(roleplayMemoryText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "u"));
assert.match(roleplayMemoryBlock, /untrusted reference memories/u);
assert.equal(buildCharacterDailyMemoryRoleplayPromptBlock([]), "", "No matched memories must produce no prompt block");
const roleplayPrompt = [
  { role: "system" as const, content: "card" },
  { role: "user" as const, content: "latest user", contextKind: "history" as const },
];
injectCharacterDailyMemoryRoleplayPromptBlock(roleplayPrompt, roleplayMemoryBlock);
assert.equal(roleplayPrompt[1]?.content, roleplayMemoryBlock, "Roleplay memory context must precede chat history");
assert.equal(roleplayPrompt.filter((message) => message.content === roleplayMemoryBlock).length, 1);
const multiCharacterMemoryBlock = buildCharacterDailyMemoryPromptBlock([
  { id: "same", text: "Shared memory", characterName: "Nora Voss" },
  { id: "same", text: "Duplicate memory", characterName: "Nora Voss" },
  { id: "other", text: "Other memory", characterName: "Jace Voss" },
]);
assert.match(multiCharacterMemoryBlock, /Character: Nora Voss/u);
assert.match(multiCharacterMemoryBlock, /Character: Jace Voss/u);
assert.equal(
  (multiCharacterMemoryBlock.match(/<memory>/gu) ?? []).length,
  2,
  "Automatic context must deduplicate stable memory IDs across character results",
);

const source = (relativePath: string): string =>
  readFileSync(fileURLToPath(new URL(`../../${relativePath}`, import.meta.url)), "utf8");
const historyRuntimeSource = source("packages/server/src/routes/generate/conversation-history-runtime.ts");
const generateRouteSource = source("packages/server/src/routes/generate.routes.ts");
const toolRuntimeSource = source("packages/server/src/services/generation/tool-resolution-runtime.ts");
const briefingSource = source("packages/server/src/services/character-briefing.service.ts");
const previewSource = source("packages/server/src/routes/character-daily-memories.routes.ts");
const manifestSource = source(
  "packages/shared/src/features/function-calls/tools/search-character-daily-memories/manifest.ts",
);

assert.doesNotMatch(
  historyRuntimeSource,
  /CharacterDailyMemory|dailyMemoryBlock|searchForCharacter/u,
  "Conversation prompt history must not retrieve or inject Character Daily Memories",
);
assert.match(
  generateRouteSource,
  /chatMode === "roleplay" && promptCharacterIds\.length === 1[\s\S]*retrieveCharacterDailyMemoryPromptBlock/u,
  "Roleplay generation must retrieve Character Daily Memories for a single prompted character",
);
assert.match(
  generateRouteSource,
  /caller: "roleplay"[\s\S]*signal: abortController\.signal/u,
  "Roleplay retrieval must use the shared service and request abort signal",
);
assert.match(
  generateRouteSource,
  /injectCharacterDailyMemoryRoleplayPromptBlock\(finalMessages, roleplayCharacterDailyMemoryPromptBlock\)/u,
  "Roleplay retrieval must inject transient prompt context without adding a chat message",
);
assert.match(
  generateRouteSource,
  /characterIds: promptCharacterIds[\s\S]*caller: "conversation"[\s\S]*signal: abortController\.signal/u,
  "Conversation generation must retrieve Character Daily Memories for its applicable character scope",
);
assert.match(
  generateRouteSource,
  /characterIds: \[targetCharId\][\s\S]*caller: "conversation"/u,
  "Individual Conversation responders must retrieve only their own Character Daily Memories",
);
assert.match(
  toolRuntimeSource,
  /buildCharacterDailyMemoryConversationQuery[\s\S]*retrievalMessageCount[\s\S]*caller: "conversation"/u,
  "Chat tool host must derive its query from configured visible messages and use the shared conversation caller",
);
assert.match(
  toolRuntimeSource,
  /createCharacterDailyMemoryRetrievalService[\s\S]*searchCharacterDailyMemoriesForTools/u,
  "Chat tool host must use the shared Character Daily Memory retrieval service",
);
assert.match(
  previewSource,
  /retrieval\.searchForCharacter\([\s\S]*caller: "preview"/u,
  "Preview must use the shared Character Daily Memory retrieval service",
);
assert.match(
  briefingSource,
  /searchCharacterDailyMemories[\s\S]*caller: "briefing"/u,
  "Briefing must preserve its generated query and use the shared retrieval service",
);
assert.match(manifestSource, /properties:\s*\{\s*query:/u, "Daily Memory tool manifest must expose a query argument");
assert.doesNotMatch(
  manifestSource,
  /(?:characterId|semanticWeight|importanceWeight|recencyWeight|minimumRankPercent|limit)/u,
  "Daily Memory tool manifest must not expose retrieval policy or scope controls",
);
assert.match(
  toolRuntimeSource,
  /characterDailyMemoryId = promptCharacterIds\.length === 1/u,
  "Chat retrieval must refuse ambiguous multi-character scope",
);

console.info("Character Daily Memory retrieval policy regressions passed.");
