// Scene summaries on a character card: each character can opt out, and saved ones can be edited.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "marinara-session-memories-"));
process.env.DATA_DIR = dir;
process.env.FILE_STORAGE_DIR = join(dir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.LOG_LEVEL = "silent";
const { buildApp } = await import("../../../packages/server/src/app.js");
const { mergeConversationCharacterMemories } =
  await import("../../../packages/server/src/services/generation/conversation-memory-context.js");
const app = await buildApp();
const provider = createServer((req, res) => {
  req.resume();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: "They found the book." }, finish_reason: "stop" }] }));
});
try {
  await app.ready();
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address();
  assert.ok(address && typeof address !== "string");
  const api = async (method: "GET" | "POST" | "PATCH", url: string, payload?: object) => {
    const response = await app.inject({ method, url, payload });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const card = async (id: string) => {
    const row = await api("GET", `/api/characters/${id}`);
    return typeof row.data === "string" ? JSON.parse(row.data) : row.data;
  };
  const connection = await api("POST", "/api/connections", {
    name: "Scene fixture",
    provider: "custom",
    model: "fixture",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
  });
  const kept = { from: "Bob", summary: "An older summary.", createdAt: "2026-01-01T00:00:00.000Z" };
  const alice = (await api("POST", "/api/characters", { data: { name: "Alice" } })).id;
  const bob = (
    await api("POST", "/api/characters", {
      data: { name: "Bob", extensions: { characterMemoriesEnabled: false, characterMemories: [kept] } },
    })
  ).id;
  const origin = await api("POST", "/api/chats", {
    name: "Origin",
    mode: "conversation",
    characterIds: [alice, bob],
    connectionId: connection.id,
  });
  const scene = await api("POST", "/api/scene/create", { intent: "empty", originChatId: origin.id });
  await api("POST", `/api/chats/${scene.chatId}/messages`, { role: "user", content: "We search the library." });
  await api("POST", "/api/scene/conclude", { sceneChatId: scene.chatId, connectionId: connection.id });

  const saved = (await card(alice)).extensions.characterMemories;
  assert.equal(saved.length, 1, "Scene summaries are saved unless the character opts out");
  assert.match(saved[0].summary, /They found the book\./u);
  assert.deepEqual((await card(bob)).extensions.characterMemories, [kept], "Opting out keeps saved summaries");

  // What the Session Memories tab sends.
  const before = await card(alice);
  await api("PATCH", `/api/characters/${alice}`, {
    data: { extensions: { characterMemories: [{ ...saved[0], summary: "Edited." }] } },
    skipVersionSnapshot: true,
  });
  const edited = await card(alice);
  assert.equal(edited.extensions.characterMemories[0].summary, "Edited.");
  assert.equal(edited.character_version, before.character_version, "Editing a summary is no new card version");
  assert.deepEqual(
    { ...edited.extensions, characterMemories: null },
    { ...before.extensions, characterMemories: null },
    "Other card settings stay",
  );
  await api("PATCH", `/api/characters/${alice}`, {
    data: { extensions: { characterMemories: [] } },
    skipVersionSnapshot: true,
  });
  assert.deepEqual((await card(alice)).extensions.characterMemories, []);

  const block = await mergeConversationCharacterMemories({
    chars: {
      getById: async () => ({
        data: {
          extensions: {
            characterMemories: [
              null,
              "text",
              { summary: 4, createdAt: new Date().toISOString() },
              { summary: "No date" },
              { summary: "Today", createdAt: new Date().toISOString() },
            ],
          },
        },
      }),
    },
    characterIds: ["one"],
    awarenessBlock: null,
    wrapFormat: "xml",
  });
  assert.match(block ?? "", /Memory from Unknown: Today/u, "A malformed entry does not hide the others");
  assert.doesNotMatch(block ?? "", /No date|text/u);
  console.log("Scene summaries respect each character's setting and can be edited.");
} finally {
  provider.closeAllConnections();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
