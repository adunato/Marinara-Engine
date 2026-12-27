// Capability API 1.838 through the real turn route, with a scripted model: an Experience that decides checks.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CapabilityTurnReference } from "../../../packages/server/src/services/capability-packages/capability-prompt-context.service.js";

const dir = mkdtempSync(join(tmpdir(), "marinara-game-systems-turn-"));
process.env.DATA_DIR = dir;
process.env.FILE_STORAGE_DIR = join(dir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.LOG_LEVEL = "silent";

const PACKAGE_ID = "my-checks";
mkdirSync(join(dir, "capability-packages"), { recursive: true });
writeFileSync(
  join(dir, "capability-packages", "installed.json"),
  JSON.stringify({
    schemaVersion: 1,
    packages: [
      {
        id: PACKAGE_ID,
        version: "1.0.0",
        manifest: {
          schemaVersion: 2,
          capabilityApi: { major: 1, minor: 838 },
          builtAgainst: { engineVersion: "2.5.3", engineCommit: "0".repeat(40) },
          id: PACKAGE_ID,
          name: "My checks",
          version: "1.0.0",
          description: "Game systems fixture.",
          engine: { min: "2.5.0", maxExclusive: "3.0.0" },
          kind: ["agent"],
          entrypoints: { agents: "agents.json", server: "server.mjs", client: "client.js" },
          contributions: {
            slots: ["game-surface"],
            gameSurface: { provides: { checks: { tool: "check" }, reputation: true } },
          },
          files: ["agents.json", "server.mjs", "client.js"].map((path) => ({ path, sha256: "a".repeat(64), bytes: 1 })),
          permissions: ["prompt-context", "tools", "ui"],
          restartRequired: true,
        },
        installedAt: "2026-12-27T00:00:00.000Z",
        // The package's own code never ran: what it owns must not depend on it.
        status: "error",
        error: "fixture",
        legacy: false,
      },
    ],
  }),
);

const requireServer = createRequire(new URL("../../../packages/server/package.json", import.meta.url));
const Fastify = requireServer("fastify") as typeof import("fastify").default;
const { getDB, closeDB } = await import("../../../packages/server/src/db/connection.js");
const { generateRoutes } = await import("../../../packages/server/src/routes/generate.routes.js");
const { createChatsStorage } = await import("../../../packages/server/src/services/storage/chats.storage.js");
const { createCharactersStorage } = await import("../../../packages/server/src/services/storage/characters.storage.js");
const { createConnectionsStorage } =
  await import("../../../packages/server/src/services/storage/connections.storage.js");
const { registerCapabilityPromptContext } =
  await import("../../../packages/server/src/services/capability-packages/capability-prompt-context.service.js");
const { registerCapabilityTool } =
  await import("../../../packages/server/src/services/capability-packages/capability-tool-registry.service.js");
const { characterDataSchema } = await import("../../../packages/shared/dist/index.js");

type SentBody = { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
type Scripted = { text: string } | { call: Record<string, unknown> };
const sent: SentBody[] = [];
let script: Scripted[] = [];
const provider = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  sent.push(JSON.parse(Buffer.concat(chunks).toString()));
  const next = script.shift() ?? { text: "The story continues." };
  const delta =
    "text" in next
      ? { content: next.text }
      : {
          tool_calls: [
            {
              index: 0,
              id: `call_${sent.length}`,
              type: "function",
              function: { name: "my_checks_check", arguments: JSON.stringify(next.call) },
            },
          ],
        };
  const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    frame({ choices: [{ index: 0, delta, finish_reason: null }] }) +
      frame({ choices: [{ index: 0, delta: {}, finish_reason: "text" in next ? "stop" : "tool_calls" }] }) +
      "data: [DONE]\n\n",
  );
});

const db = await getDB();
const chats = createChatsStorage(db);
const app = Fastify();
app.decorate("db", db);
await app.register(generateRoutes, { prefix: "/api/generate" });

const turns: Array<CapabilityTurnReference | undefined> = [];
const releases = [
  registerCapabilityTool(PACKAGE_ID, {
    name: "check",
    description: "Decide a check.",
    parameters: {
      type: "object",
      properties: { skill: { type: "string" } },
      required: ["skill"],
      additionalProperties: false,
    },
    handler: (args, call) => {
      turns.push(call.turn);
      return { result: "success", skill: args.skill, details: { secret: "SECRET_MATHS" } };
    },
  }),
  registerCapabilityPromptContext(PACKAGE_ID, async () => ({
    provides: { checks: { instructions: "- HOW_TO_CHECK", status: "VALUES_NOW" } },
  })),
];

const builtInDice = /skill_check|\[dice:|\[\[roll:|roll_dice|\[branch|check tag|\[reputation/iu;
const promptOf = (body: SentBody) => body.messages.map((message) => JSON.stringify(message.content)).join("\n");

try {
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
  const address = provider.address();
  assert.ok(address && typeof address === "object");
  const connection = await createConnectionsStorage(db).create({
    name: "Fixture",
    provider: "custom",
    model: "fixture",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: "fixture",
  });
  const character = await createCharactersStorage(db).create(
    characterDataSchema.parse({ name: "Mira", first_mes: "" }),
  );
  const startGame = async (metadata: Record<string, unknown>) => {
    const chat = await chats.create({
      name: "Game systems",
      mode: "game",
      characterIds: [character!.id],
      connectionId: connection!.id,
    } as Parameters<typeof chats.create>[0]);
    assert.ok(chat);
    await chats.patchMetadata(chat.id, { enableMemoryRecall: false, manualTrackers: true, ...metadata });
    await chats.createMessage({ chatId: chat.id, role: "user", content: "I smile at Mira." } as never);
    return chat.id;
  };
  const run = async (chatId: string, replies: Scripted[], extra: Record<string, unknown> = {}) => {
    sent.length = 0;
    script = replies;
    const response = await app.inject({ method: "POST", url: "/api/generate/", payload: { chatId, ...extra } });
    assert.equal(response.statusCode, 200, response.body);
    return response.body;
  };
  const lastReply = async (chatId: string) => {
    const message = (await chats.listMessages(chatId)).filter((row) => row.role === "assistant").at(-1);
    return message ? { ...message, extra: JSON.parse(String(message.extra)) as Record<string, unknown> } : null;
  };

  // The user has turned the built-in dice tool on for this chat: it is still not offered.
  const chatId = await startGame({ gameExperienceId: PACKAGE_ID, enableTools: true, activeToolIds: ["roll_dice"] });

  // ── A turn with a check: one request to ask, one to write ──
  let body = await run(chatId, [
    { call: { skill: "Flirtation" } },
    { text: 'Mira laughs.\n[skill_check: skill="Charm" dc="12"]\nShe nods. [reputation: npc="Mira" action="helped"]' },
  ]);
  assert.doesNotMatch(body, /"type":"error"/u);
  assert.equal(sent.length, 2);
  for (const request of sent) {
    assert.doesNotMatch(promptOf(request).replace(/my_checks_check/gu, ""), builtInDice);
    const tools = request.tools?.map((tool) => tool.function.name) ?? [];
    assert.ok(tools.includes("my_checks_check") && !tools.includes("roll_dice"), tools.join());
    assert.match(promptOf(request), /HOW_TO_CHECK/u);
    assert.match(promptOf(request), /VALUES_NOW/u);
  }
  assert.doesNotMatch(promptOf(sent[1]!), /SECRET_MATHS/u, "the model reads the result, not the details");
  const saved = {
    tool: "my_checks_check",
    result: { result: "success", skill: "Flirtation", details: { secret: "SECRET_MATHS" } },
  };
  let reply = await lastReply(chatId);
  assert.equal(reply?.content, "Mira laughs.\nShe nods.");
  assert.deepEqual(reply?.extra.experienceChecks, [saved]);
  assert.ok(!reply?.extra.gameDiceTurn, "no built-in dice pass ran");
  assert.match(turns[0]?.replyKey ?? "", /:after:/u);

  // ── Writing it again: a version without a check does not inherit the old one ──
  await run(chatId, [{ text: "Mira looks away." }], { regenerateMessageId: reply!.id });
  assert.equal(sent.length, 1, "a turn without a check makes no extra request");
  reply = await lastReply(chatId);
  assert.equal(reply?.activeSwipeIndex, 1);
  assert.deepEqual(reply?.extra.experienceChecks, []);
  const first = (await chats.getSwipes(reply!.id)).find((swipe) => swipe.index === 0);
  assert.deepEqual(JSON.parse(String(first?.extra)).experienceChecks, [saved], "the first version keeps its check");

  // ── Both outcomes in one reply: refused, nothing saved, and the retry is the same reply ──
  await chats.createMessage({ chatId, role: "user", content: "I climb." } as never);
  const count = (await chats.listMessages(chatId)).length;
  turns.length = 0;
  body = await run(chatId, [
    { call: { skill: "Climb" } },
    { text: "[branch: a]\n[on success] Up.\n[on failure] Down.\n[/branch]" },
  ]);
  assert.match(body, /"type":"error"/u);
  assert.equal((await chats.listMessages(chatId)).length, count);
  await run(chatId, [{ call: { skill: "Climb" } }, { text: "You reach the top." }]);
  assert.equal((await chats.listMessages(chatId)).length, count + 1);
  assert.equal(turns[0]?.replyKey, turns[1]?.replyKey);

  // ── The package's wording is missing: still no built-in dice ──
  releases.pop()!();
  await chats.createMessage({ chatId, role: "user", content: "I wait." } as never);
  await run(chatId, [{ text: "Nothing happens." }]);
  assert.doesNotMatch(promptOf(sent[0]!).replace(/my_checks_check/gu, ""), builtInDice);

  // ── Another game is untouched ──
  const plain = await startGame({});
  await run(plain, [{ text: "The story continues." }]);
  assert.match(promptOf(sent[0]!), builtInDice);
  const offered = sent[0]!.tools?.map((tool) => tool.function.name) ?? [];
  assert.ok(!offered.includes("my_checks_check"), offered.join());
  assert.ok(!("experienceChecks" in ((await lastReply(plain))?.extra ?? {})));
  console.log("capability game systems turn regression passed");
} finally {
  releases.forEach((release) => release());
  await app.close();
  provider.close();
  await closeDB();
  rmSync(dir, { recursive: true, force: true });
}
