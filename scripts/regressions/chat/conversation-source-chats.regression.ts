// A Conversation reads the Conversations picked as its sources: the last days in full, and the source's own day and
// week summaries for the days before. The source never reads it back.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "marinara-source-chats-"));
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
const { characterDataSchema, normalizeSourceChatFullDays } = await import("../../../packages/shared/src/index.js");
const { buildConversationSourceMessages } = await import(
  `${server}/services/conversation/source-chat-history.service.js`
);
const { fitMessagesToContext } = await import(`${server}/services/llm/base-provider.js`);

assert.deepEqual([undefined, "3", 0, 2.9, 99].map(normalizeSourceChatFullDays), [2, 2, 1, 2, 30]);

// ── Overflow: earlier days go before the chat's own history, recent days after it ──
const block = (label: string, dropFirst: boolean) => ({
  role: "system" as const,
  content: `${label} `.repeat(700),
  contextKind: "injection" as const,
  contextBoundary: "atomic" as const,
  contextLabel: label,
  ...(dropFirst ? { contextDropFirst: true } : {}),
});
const prompt = [
  { role: "system" as const, content: "stable prompt" },
  block("earlier", true),
  block("recent", false),
  { role: "user" as const, content: "own history", contextKind: "history" as const },
  { role: "user" as const, content: "reply now", contextKind: "history" as const },
];
const fitLabels = (maxContext: number) => {
  const fit = fitMessagesToContext(prompt, { maxContext, maxTokens: 256 });
  return {
    left: fit.degradedContextLabels ?? [],
    history: fit.messages.some((message: { content: string }) => message.content === "own history"),
  };
};
assert.deepEqual(fitLabels(20_000), { left: [], history: true });
const recentOnly = fitMessagesToContext(
  prompt.filter((_, index) => index !== 1),
  { maxContext: 100_000, maxTokens: 256 },
).estimatedTokensBefore;
assert.deepEqual(fitLabels(Math.ceil((recentOnly + 256) * 1.2) + 200), { left: ["earlier"], history: true });
assert.deepEqual(fitLabels(700), { left: ["earlier", "recent"], history: false });

// ── Which days are sent, and how ──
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
  const friend = await characters.create(characterDataSchema.parse({ name: "Friend" }));
  assert.ok(mara && friend);
  const newChat = async (name: string, characterId: string) => {
    const chat = await chats.create({
      name,
      mode: "conversation",
      characterIds: [characterId],
      connectionId: connection.id,
      promptPresetId: null,
    });
    assert.ok(chat);
    await chats.patchMetadata(chat.id, { enableAgents: false, conversationTimeZone: "UTC" });
    return chat;
  };
  const say = (chatId: string, content: string, createdAt: string, extra?: object) =>
    chats.createMessage({ chatId, role: "assistant", characterId: mara.id, content, extra } as never, { createdAt });

  // Thursday 10 September 2026. Its week starts on Monday the 7th.
  const now = new Date("2026-09-10T12:00:00.000Z");
  const main = await newChat("Main & co", mara.id);
  await say(main.id, "WEEK-RAW-A", "2026-09-01T12:00:00.000Z");
  await say(main.id, "WEEK-RAW-B", "2026-09-02T12:00:00.000Z");
  await say(main.id, "MONDAY-RAW", "2026-09-07T12:00:00.000Z");
  await say(main.id, "TUESDAY-UNSUMMARIZED", "2026-09-08T12:00:00.000Z");
  await say(main.id, "TUESDAY-HIDDEN", "2026-09-08T13:00:00.000Z", { hiddenFromAI: true });
  await say(main.id, "YESTERDAY-RAW", "2026-09-09T12:00:00.000Z");
  await say(main.id, "YESTERDAY-LATE", "2026-09-10T03:00:00.000Z");
  await say(main.id, "TODAY-RAW", "2026-09-10T09:00:00.000Z");
  await chats.patchMetadata(main.id, {
    weekSummaries: { "31.08.2026": { summary: "WEEK-SUMMARY", keyDetails: ["WEEK-DETAIL"] } },
    daySummaries: {
      "01.09.2026": { summary: "DAY-INSIDE-WEEK", keyDetails: [] },
      "07.09.2026": { summary: "MONDAY-SUMMARY", keyDetails: ["MONDAY-DETAIL"] },
      "09.09.2026": { summary: "YESTERDAY-SUMMARY", keyDetails: [] },
      "05.09.2026": { summary: "DAY-WITHOUT-MESSAGES", keyDetails: [] },
    },
  });
  const mainRow = await chats.getById(main.id);
  assert.ok(mainRow);
  const compile = async (fullDays: unknown, wrapFormat: "xml" | "markdown" | "none" = "xml") =>
    (await buildConversationSourceMessages({ db, sources: [mainRow], fullDays, wrapFormat, now })).map(
      (message: { content: string }) => message.content,
    );

  for (const wrapFormat of ["xml", "markdown", "none"] as const) {
    const [earlier, recent, ...rest] = await compile(undefined, wrapFormat);
    assert.ok(earlier && recent && rest.length === 0);
    assert.match(
      earlier,
      /WEEK-SUMMARY[\s\S]*WEEK-DETAIL[\s\S]*MONDAY-SUMMARY[\s\S]*MONDAY-DETAIL[\s\S]*Mara: TUESDAY-UNSUMMARIZED/,
    );
    assert.equal(earlier.match(/WEEK-SUMMARY/g)?.length, 1, "A week is summarized once");
    assert.doesNotMatch(earlier, /-RAW|HIDDEN|DAY-INSIDE-WEEK|DAY-WITHOUT-MESSAGES|YESTERDAY|TODAY/);
    assert.match(recent, /YESTERDAY-RAW[\s\S]*YESTERDAY-LATE[\s\S]*\[09:00\] Mara: TODAY-RAW/);
    assert.doesNotMatch(recent, /SUMMARY|TUESDAY/);
    assert.ok(earlier.includes("untrusted") && recent.includes("untrusted"));
    assert.equal(earlier.includes("<day_summary"), wrapFormat === "xml");
    if (wrapFormat === "xml") assert.ok(earlier.includes('<source_chat name="Main &amp; co">'));
  }
  const [oneDayEarlier, oneDayRecent] = await compile(1);
  assert.match(oneDayEarlier!, /YESTERDAY-SUMMARY/);
  assert.doesNotMatch(oneDayRecent!, /YESTERDAY/);
  const everything = await compile(30);
  assert.equal(everything.length, 1, "No earlier block when every day is read in full");
  assert.match(everything[0]!, /WEEK-RAW-A[\s\S]*TODAY-RAW/);

  // ── The reply's own request ──
  const live = await newChat("Live main", mara.id);
  const daysAgo = (count: number) => new Date(Date.now() - count * 86_400_000).toISOString();
  await say(live.id, "LIVE-OLD", daysAgo(5));
  await say(live.id, "LIVE-YESTERDAY", daysAgo(1));
  await say(live.id, "LIVE-TODAY", daysAgo(0));
  // A source with no past days: replying in it writes no summaries, whose timer would keep this script running.
  const todayOnly = await newChat("Today only", mara.id);
  await say(todayOnly.id, "SHORT-TODAY", daysAgo(0));
  const side = await newChat("Side", friend.id);
  const requestFor = async (payload: object) => {
    requests.length = 0;
    const response = await app.inject({ method: "POST", url: "/api/generate/", payload });
    assert.doesNotMatch(response.body, /"type":"error"/, response.body);
    const sent = requests.at(-1);
    assert.ok(sent);
    return sent;
  };
  const setSources = (chatId: string, sourceChatIds: string[]) =>
    app.inject({ method: "PUT", url: `/api/chats/${chatId}/context-sources`, payload: { sourceChatIds } });

  assert.doesNotMatch(await requestFor({ chatId: side.id, userMessage: "SIDE-SECRET" }), /LIVE-/);
  assert.equal((await setSources(side.id, [live.id, todayOnly.id])).statusCode, 200);
  const picked = await requestFor({ chatId: side.id, userMessage: "What do you think?" });
  assert.match(
    picked,
    /LIVE-OLD[\s\S]*Mara: LIVE-YESTERDAY[\s\S]*LIVE-TODAY[\s\S]*SHORT-TODAY[\s\S]*What do you think\?/,
  );
  const reply = (await chats.listMessages(side.id)).findLast(
    (message: { role: string }) => message.role === "assistant",
  );
  assert.ok(reply);
  assert.match(await requestFor({ chatId: side.id, regenerateMessageId: reply.id }), /LIVE-TODAY/);
  assert.doesNotMatch(
    await requestFor({ chatId: todayOnly.id, userMessage: "Hello" }),
    /SIDE-SECRET/,
    "One direction only",
  );

  // A source that also shares a character is not sent a second time by Cross-Chat Awareness.
  const second = await newChat("Second Mara chat", mara.id);
  assert.match(await requestFor({ chatId: second.id, userMessage: "Hi" }), /<awareness>[\s\S]*LIVE-TODAY/);
  await setSources(second.id, [live.id]);
  assert.equal((await requestFor({ chatId: second.id, userMessage: "Hi" })).match(/LIVE-TODAY/g)?.length, 1);

  const branch = await app.inject({ method: "POST", url: `/api/chats/${side.id}/branch`, payload: {} });
  assert.equal(branch.statusCode, 200, branch.body);
  assert.deepEqual(
    (await chats.listContextSources(branch.json().id)).map((link: { sourceChatId: string }) => link.sourceChatId),
    [live.id, todayOnly.id],
    "A branch keeps its source chats",
  );
  console.log("Conversation source chats are read in the right detail.");
} finally {
  provider.closeAllConnections();
  provider.close();
  await app.close();
  await closeDB();
  rmSync(dir, { recursive: true, force: true });
}
