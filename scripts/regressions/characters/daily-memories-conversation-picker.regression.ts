import assert from "node:assert/strict";
import { chats, messages } from "../../../packages/server/src/db/schema/index.js";
import {
  discoverCharacterDailyMemoryConversations,
  discoverCharacterDailyMemorySources,
} from "../../../packages/server/src/services/character-daily-memories/formation.service.js";
import type { DB } from "../../../packages/server/src/db/connection.js";

const characterId = "jace-voss";
const historicalMessage = {
  id: "historical-message",
  chatId: "historical-chat",
  role: "assistant",
  characterId,
  content: "A durable detail from Jace's earlier conversation.",
  extra: "{}",
  createdAt: "2026-01-15T12:00:00.000Z",
};

const chatRows = [
  {
    id: "historical-chat",
    name: "Jace's history",
    mode: "conversation",
    characterIds: JSON.stringify([characterId]),
    createdAt: "2026-01-15T11:00:00.000Z",
  },
  {
    id: "roleplay-chat",
    name: "Jace roleplay",
    mode: "roleplay",
    characterIds: JSON.stringify([characterId]),
    createdAt: "2026-01-15T11:30:00.000Z",
  },
  {
    id: "other-character-chat",
    name: "Someone else",
    mode: "conversation",
    characterIds: JSON.stringify(["other-character"]),
    createdAt: "2026-01-15T11:45:00.000Z",
  },
  {
    id: "hidden-chat",
    name: "Hidden Jace history",
    mode: "conversation",
    characterIds: JSON.stringify([characterId]),
    createdAt: "2026-01-15T11:50:00.000Z",
  },
];

const messageRows = [
  historicalMessage,
  {
    ...historicalMessage,
    id: "roleplay-message",
    chatId: "roleplay-chat",
  },
  {
    ...historicalMessage,
    id: "other-character-message",
    chatId: "other-character-chat",
  },
  {
    ...historicalMessage,
    id: "hidden-message",
    chatId: "hidden-chat",
    extra: JSON.stringify({ hiddenFromAI: true }),
  },
];

function createFakeDb(): DB {
  return {
    select() {
      let table: unknown;
      let rows: unknown[] = [];
      const query = {
        from(nextTable: unknown) {
          table = nextTable;
          rows = table === chats ? chatRows : table === messages ? messageRows : [];
          return query;
        },
        where(condition: unknown) {
          if (table === chats) {
            rows = chatRows.filter((chat) => chat.mode === "conversation");
          } else if (table === messages) {
            const conditions = (condition as { conditions?: Array<{ right?: unknown }> }).conditions ?? [];
            const chatId = conditions[0]?.right;
            rows = messageRows.filter((message) => message.chatId === chatId);
          }
          return query;
        },
        orderBy() {
          if (table === chats) return Promise.resolve(rows);
          if (table === messages) return Promise.resolve(rows);
          throw new Error("Unexpected table in fake DB query");
        },
      };
      return query;
    },
  } as unknown as DB;
}

const db = createFakeDb();
const conversations = await discoverCharacterDailyMemoryConversations(db, characterId);
assert.deepEqual(
  conversations.map(({ id }) => id),
  ["historical-chat"],
  "preview choices include historical participant Conversations only",
);
assert.equal(conversations[0]?.firstEligibleMessageAt, historicalMessage.createdAt);

const windowSources = await discoverCharacterDailyMemorySources(db, characterId, {
  dayKey: "2026-01-15",
  windowStartAt: "2026-01-15T00:00:00.000Z",
  windowEndAt: "2026-01-15T00:01:00.000Z",
  handoverTime: "00:01",
});
assert.deepEqual(windowSources, [], "formation discovery remains constrained to its completed memory window");

console.info("Character Daily Memories conversation picker regressions passed.");
