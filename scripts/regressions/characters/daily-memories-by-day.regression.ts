import assert from "node:assert/strict";
import {
  buildCharacterDailyMemoryPromptBlock,
  groupCharacterDailyMemoryResults,
} from "../../../packages/server/src/services/character-daily-memories/retrieval.service.js";

const grouped = groupCharacterDailyMemoryResults(
  [
    { dayId: "older", text: "Older memory", importance: 2 },
    { dayId: "newer", text: "First newer memory", importance: 5 },
    { dayId: "newer", text: "Second newer memory", importance: 1 },
  ],
  [
    { id: "older", dayKey: "2026-09-10" },
    { id: "newer", dayKey: "2026-09-12" },
  ],
);

assert.deepEqual(grouped, [
  {
    date: "2026-09-12",
    memories: [
      { text: "First newer memory", importance: 5 },
      { text: "Second newer memory", importance: 1 },
    ],
  },
  { date: "2026-09-10", memories: [{ text: "Older memory", importance: 2 }] },
]);

const prompt = buildCharacterDailyMemoryPromptBlock(
  grouped.flatMap((day) => day.memories.map((memory) => ({ ...memory, date: day.date }))),
);
assert.match(prompt, /<character_memory_days>[\s\S]*<day date="2026-09-12">[\s\S]*<day date="2026-09-10">/);
assert.match(prompt, /<memory importance="5">\nFirst newer memory\n<\/memory>/);
assert.doesNotMatch(prompt, /rankScore|createdAt|memory-[0-9]+/);

console.log("Character Daily Memory day grouping regression passed.");
