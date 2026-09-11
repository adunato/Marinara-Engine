import assert from "node:assert/strict";
import {
  executeToolCallForModel,
  projectCharacterDailyMemorySearchResult,
} from "../../packages/server/src/services/tools/tool-executor.js";

const retrievalResult = {
  available: true,
  results: [
    {
      id: "memory-1",
      characterId: "jace-voss",
      dayId: "day-1",
      runId: "run-1",
      text: "Jace reconciled with his sister.",
      importance: 5,
      embedding: [0.1, 0.2, 0.3],
      embeddingSpaceId: "local-minilm-v1",
      sourceConversationName: "Family dinner",
      createdAt: "2026-09-04T12:00:00.000Z",
      updatedAt: "2026-09-04T12:00:00.000Z",
      semanticScore: 0.9,
      importanceScore: 1,
      recencyScore: 0.8,
      rankScore: 0.92,
    },
  ],
  diagnostics: {
    caller: "briefing",
    scopeKind: "character",
    available: true,
    candidateCount: 4,
    eligibleCount: 3,
    returnedCount: 1,
    policyVersion: "character-daily-memory-v1",
  },
};

const projected = projectCharacterDailyMemorySearchResult(retrievalResult);

assert.deepEqual(projected, {
  available: true,
  results: [
    {
      id: "memory-1",
      text: "Jace reconciled with his sister.",
      importance: 5,
      createdAt: "2026-09-04T12:00:00.000Z",
      sourceConversationName: "Family dinner",
      rankScore: 0.92,
    },
  ],
  diagnostics: {
    caller: "briefing",
    scopeKind: "character",
    available: true,
    candidateCount: 4,
    eligibleCount: 3,
    returnedCount: 1,
    policyVersion: "character-daily-memory-v1",
  },
});

const serialized = JSON.stringify(projected);
assert.doesNotMatch(serialized, /embedding|embeddingSpaceId/u, "Tool results must not expose embedding internals");

const modelResult = await executeToolCallForModel(
  {
    id: "tool-call-1",
    function: {
      name: "search_character_daily_memories",
      arguments: JSON.stringify({ query: "family relationships" }),
    },
  },
  { searchCharacterDailyMemories: async () => retrievalResult },
);
assert.deepEqual(JSON.parse(modelResult), projected, "The model-facing tool path must apply the safe projection");
console.info("Character Daily Memory tool result projection regressions passed.");
