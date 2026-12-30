import assert from "node:assert/strict";
import type { CharacterDailyMemory } from "@marinara-engine/shared";
import {
  buildCharacterDailyMemoryConversationQuery,
  normalizeCharacterDailyMemoryRetrievalSettings,
  rankCharacterDailyMemories,
} from "../../../packages/server/src/services/character-daily-memories/retrieval.service.js";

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

console.info("Character Daily Memory retrieval policy regressions passed.");
