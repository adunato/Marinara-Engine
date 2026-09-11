import assert from "node:assert/strict";
import {
  filterCurrentLogicalDayMessages,
  shouldInjectExplicitCurrentDaySources,
} from "../../packages/server/src/services/conversation/current-day-context.service.js";
import { fitMessagesToContext } from "../../packages/server/src/services/llm/base-provider.js";

const now = new Date("2026-09-11T12:00:00.000Z");
const rows = [
  {
    id: "before-rollover",
    chatId: "source",
    role: "user",
    characterId: null,
    content: "late yesterday",
    createdAt: "2026-09-11T02:59:00.000Z",
    extra: "{}",
  },
  {
    id: "after-rollover",
    chatId: "source",
    role: "assistant",
    characterId: "char",
    content: "today",
    createdAt: "2026-09-11T04:01:00.000Z",
    extra: "{}",
  },
  {
    id: "hidden",
    chatId: "source",
    role: "user",
    characterId: null,
    content: "secret",
    createdAt: "2026-09-11T05:00:00.000Z",
    extra: JSON.stringify({ hiddenFromAI: true }),
  },
  {
    id: "system",
    chatId: "source",
    role: "system",
    characterId: null,
    content: "not transcript",
    createdAt: "2026-09-11T06:00:00.000Z",
    extra: "{}",
  },
  {
    id: "old",
    chatId: "source",
    role: "user",
    characterId: null,
    content: "yesterday",
    createdAt: "2026-09-10T12:00:00.000Z",
    extra: "{}",
  },
];

const selected = filterCurrentLogicalDayMessages(rows, now, "Europe/London", 4);
assert.deepEqual(
  selected.map((message) => message.id),
  ["after-rollover"],
);
assert.equal(selected[0]?.content, "today");

console.log("current-day-context regression passed");

const atomicTranscript = "[source message]".repeat(1_200);
const fit = fitMessagesToContext(
  [
    { role: "system", content: "stable prompt" },
    {
      role: "system",
      content: atomicTranscript,
      contextKind: "injection",
      contextBoundary: "atomic",
      contextLabel: "cr059-current-day-sources",
    },
    { role: "user", content: "reply now" },
  ],
  { maxContext: 900, maxTokens: 256 },
);
assert.deepEqual(fit.degradedContextLabels, ["cr059-current-day-sources"]);
assert.equal(
  fit.messages.some((message) => message.content.includes("source message")),
  false,
);
assert.equal(
  fit.messages.some((message) => message.content.includes("[Truncated to fit context window]")),
  false,
);
console.log("atomic overflow regression passed");

for (const generationKind of ["normal", "regenerate", "impersonate"] as const) {
  assert.equal(
    shouldInjectExplicitCurrentDaySources({ chatMode: "roleplay", generationKind }),
    true,
    `explicit Roleplay/Scene sources must survive ${generationKind} generation`,
  );
}
for (const chatMode of ["conversation", "game"] as const) {
  assert.equal(
    shouldInjectExplicitCurrentDaySources({ chatMode, generationKind: "normal" }),
    false,
    `${chatMode} targets must not receive explicit Roleplay/Scene source context`,
  );
}
console.log("explicit source generation-kind regression passed");
