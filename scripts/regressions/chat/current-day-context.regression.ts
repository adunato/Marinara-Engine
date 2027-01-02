// Today's messages from other chats reach the reply's own request: automatically between Conversations that share a
// character, and from the source chats picked for a Roleplay.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "marinara-current-day-"));
process.env.DATA_DIR = dir;
process.env.FILE_STORAGE_DIR = join(dir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.LOG_LEVEL = "silent";
const requireServer = createRequire(new URL("../../../packages/server/package.json", import.meta.url));
const Fastify = requireServer("fastify") as typeof import("fastify").default;
const server = "../../../packages/server/src";
const { getDB, closeDB } = await import(`${server}/db/connection.js`);
const { generateRoutes } = await import(`${server}/routes/generate.routes.js`);
const { chatsRoutes } = await import(`${server}/routes/chats.routes.js`);
const { createChatsStorage } = await import(`${server}/services/storage/chats.storage.js`);
const { createCharactersStorage } = await import(`${server}/services/storage/characters.storage.js`);
const { createConnectionsStorage } = await import(`${server}/services/storage/connections.storage.js`);
const { characterDataSchema } = await import("../../../packages/shared/src/index.js");
const { compileCurrentDaySources, filterCurrentLogicalDayMessages } = await import(
  `${server}/services/conversation/current-day-context.service.js`
);
const { fitMessagesToContext } = await import(`${server}/services/llm/base-provider.js`);
const { postProcessMessages } = await import(`${server}/routes/generate/generate-route-utils.js`);

// ── The source's own day: time zone, rollover hour and visibility ──
const row = (id: string, createdAt: string, extra: unknown = {}, role = "user") => ({
  id,
  chatId: "source",
  role,
  characterId: null,
  content: id,
  createdAt,
  extra: JSON.stringify(extra),
});
assert.deepEqual(
  filterCurrentLogicalDayMessages(
    [
      row("yesterday", "2026-09-10T12:00:00.000Z"),
      row("before-rollover", "2026-09-11T02:59:00.000Z"),
      row("after-rollover", "2026-09-11T04:01:00.000Z", {}, "assistant"),
      row("hidden", "2026-09-11T05:00:00.000Z", { hiddenFromAI: true }),
      row("system", "2026-09-11T06:00:00.000Z", {}, "system"),
    ],
    new Date("2026-09-11T12:00:00.000Z"),
    "Europe/London",
    4,
  ).map((message: { id: string }) => message.id),
  ["after-rollover"],
);

// ── Overflow leaves the block out whole, says so, and leaves neighbouring context alone ──
const atomic = {
  role: "system" as const,
  content: "[source message]".repeat(1_200),
  contextKind: "injection" as const,
  contextBoundary: "atomic" as const,
  contextLabel: "sources",
};
const fit = fitMessagesToContext(
  [{ role: "system", content: "stable prompt" }, atomic, { role: "user", content: "reply now" }],
  { maxContext: 900, maxTokens: 256 },
);
assert.deepEqual(fit.degradedContextLabels, ["sources"]);
assert.deepEqual(
  fit.messages.map((message: { content: string }) => message.content),
  ["stable prompt", "reply now"],
);
const joined = postProcessMessages([atomic, { role: "system", content: "Core instructions" }]);
assert.equal(joined.length, 1);
assert.equal(joined[0]!.contextBoundary, undefined, "Instructions joined to the block must not be left out with it");

const requests: string[] = [];
const provider = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const body = JSON.parse(Buffer.concat(chunks).toString());
  requests.push((body.messages ?? []).map((message: { content: unknown }) => String(message.content)).join("\n"));
  const choice = { index: 0, finish_reason: "stop" };
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(`data: ${JSON.stringify({ choices: [{ ...choice, delta: { content: "Reply." } }] })}\n\ndata: [DONE]\n\n`);
  } else {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ ...choice, message: { role: "assistant", content: "Reply." } }] }));
  }
});
const db = await getDB();
const chats = createChatsStorage(db);
const characters = createCharactersStorage(db);
const app = Fastify();
app.decorate("db", db);
await app.register(generateRoutes, { prefix: "/api/generate" });
await app.register(chatsRoutes, { prefix: "/api/chats" });
try {
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
  const address = provider.address();
  assert.ok(address && typeof address === "object");
  const connection = await createConnectionsStorage(db).create({
    name: "Local fixture",
    provider: "custom",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "fixture",
    apiKey: "fixture",
  });
  const mara = await characters.create(characterDataSchema.parse({ name: "Mara" }));
  const other = await characters.create(characterDataSchema.parse({ name: "Other" }));
  assert.ok(mara && other);
  const newChat = async (name: string, mode: "conversation" | "roleplay", characterId: string) => {
    const chat = await chats.create({
      name,
      mode,
      characterIds: [characterId],
      connectionId: connection.id,
      promptPresetId: null,
    });
    assert.ok(chat);
    await chats.patchMetadata(chat.id, { enableAgents: false });
    return chat;
  };
  const say = (chatId: string, content: string, options: { extra?: object; createdAt?: string } = {}) =>
    chats.createMessage(
      { chatId, role: "assistant", characterId: mara.id, content, extra: options.extra } as never,
      options.createdAt ? { createdAt: options.createdAt } : null,
    );
  /** What the reply's request to the model said. */
  const requestFor = async (payload: object) => {
    requests.length = 0;
    const response = await app.inject({ method: "POST", url: "/api/generate/", payload });
    assert.doesNotMatch(response.body, /"type":"error"/, response.body);
    const main = requests.at(-1);
    assert.ok(main);
    return main;
  };

  const target = await newChat("Target", "conversation", mara.id);
  const peer = await newChat("Peer", "conversation", mara.id);
  const stranger = await newChat("Stranger", "conversation", other.id);
  await say(peer.id, "PEER-TODAY the kettle broke");
  await say(peer.id, "PEER-HIDDEN", { extra: { hiddenFromAI: true } });
  await say(peer.id, "PEER-OLD", { createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString() });
  await say(stranger.id, "STRANGER-TODAY");

  const conversation = await requestFor({ chatId: target.id, userMessage: "Hi" });
  assert.match(conversation, /Mara: PEER-TODAY the kettle broke/, "A shared character knows today's other chat");
  assert.doesNotMatch(conversation, /PEER-HIDDEN|PEER-OLD|STRANGER-TODAY/);
  await chats.patchMetadata(target.id, { crossChatAwareness: false });
  assert.doesNotMatch(await requestFor({ chatId: target.id, userMessage: "Hi again" }), /PEER-TODAY/);

  const roleplay = await newChat("Roleplay", "roleplay", mara.id);
  assert.doesNotMatch(await requestFor({ chatId: roleplay.id, userMessage: "Enter" }), /PEER-TODAY|STRANGER-TODAY/);
  const setSources = (sourceChatIds: string[], chatId = roleplay.id) =>
    app.inject({ method: "PUT", url: `/api/chats/${chatId}/context-sources`, payload: { sourceChatIds } });
  assert.equal((await setSources([roleplay.id])).statusCode, 400, "A chat is never its own source");
  assert.equal(
    (await setSources([roleplay.id], target.id)).statusCode,
    400,
    "A Conversation takes only Conversations as sources",
  );
  assert.equal((await setSources([stranger.id, peer.id, peer.id])).statusCode, 200);

  const picked = await requestFor({ chatId: roleplay.id, userMessage: "Continue" });
  assert.match(picked, /STRANGER-TODAY[\s\S]*PEER-TODAY/, "Picked chats keep their order");
  assert.doesNotMatch(picked, /PEER-HIDDEN|PEER-OLD/);
  const reply = (await chats.listMessages(roleplay.id)).findLast(
    (message: { role: string }) => message.role === "assistant",
  );
  assert.ok(reply);
  assert.match(
    await requestFor({ chatId: roleplay.id, regenerateMessageId: reply.id }),
    /PEER-TODAY/,
    "A regenerated reply still sees its source chats",
  );
  assert.doesNotMatch(
    await requestFor({ chatId: stranger.id, userMessage: "Hello" }),
    /Enter|Continue/,
    "Sources never receive the Roleplay",
  );

  const peerRow = await chats.getById(peer.id);
  assert.ok(peerRow);
  for (const wrapFormat of ["xml", "markdown", "none"] as const) {
    const block = await compileCurrentDaySources({ db, sources: [peerRow], wrapFormat, explicit: true });
    assert.ok(block?.includes("PEER-TODAY") && block.includes("untrusted"));
    assert.equal(block.includes("<current_day_messages>"), wrapFormat === "xml");
  }

  const listed = await app.inject({ method: "GET", url: `/api/chats/${roleplay.id}/context-sources` });
  assert.deepEqual(
    listed.json().map((link: { sourceName: string }) => link.sourceName),
    ["Stranger", "Peer"],
  );
  await chats.remove(stranger.id);
  assert.deepEqual(
    (await chats.listContextSources(roleplay.id)).map((link: { sourceChatId: string }) => link.sourceChatId),
    [peer.id],
    "Deleting a chat removes it as a source",
  );
  console.log("Current-day context reaches the right chats.");
} finally {
  provider.closeAllConnections();
  provider.close();
  await app.close();
  await closeDB();
  rmSync(dir, { recursive: true, force: true });
}
