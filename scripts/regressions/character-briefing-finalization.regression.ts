import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFileNativeDB } from "../../packages/server/src/db/file-backed-store.js";
import { apiConnections, characterBriefings, characters } from "../../packages/server/src/db/schema/index.js";
import { createCharacterBriefingService } from "../../packages/server/src/services/character-briefing.service.js";

const connectionId = "briefing-finalization-connection";
const successCharacterId = "briefing-finalization-success";
const invalidCharacterId = "briefing-finalization-invalid";
const noToolCharacterId = "briefing-finalization-no-tool";
const sourceTemplate = "Before [[Summarize the current situation]] after";
const previousBriefing = "Previously published briefing";

type Scenario = "success" | "invalid-final" | "no-tool";
let scenario: Scenario = "success";
let requestBodies: Array<Record<string, unknown>> = [];

function completion(message: Record<string, unknown>, finishReason: string): string {
  return JSON.stringify({
    id: "briefing-fixture-completion",
    object: "chat.completion",
    choices: [{ index: 0, message, finish_reason: finishReason }],
  });
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function respond(response: ServerResponse, body: string): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(body);
}

const fakeProviderServer = createServer(async (request, response) => {
  try {
    const body = await readBody(request);
    requestBodies.push(body);
    const callNumber = requestBodies.length;
    if (scenario === "no-tool" || (scenario === "invalid-final" && callNumber === 3)) {
      respond(
        response,
        completion(
          { role: "assistant", content: scenario === "no-tool" ? '{"replacement":"Direct result"}' : "not json" },
          "stop",
        ),
      );
      return;
    }
    if (callNumber === 1) {
      respond(
        response,
        completion(
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "memory-call-1",
                type: "function",
                function: { name: "search_character_daily_memories", arguments: '{"query":"current"}' },
              },
            ],
          },
          "tool_calls",
        ),
      );
      return;
    }
    if (callNumber === 2) {
      respond(response, completion({ role: "assistant", content: "I found the relevant memories." }, "stop"));
      return;
    }
    respond(response, completion({ role: "assistant", content: '{"replacement":"Updated briefing"}' }, "stop"));
  } catch (error) {
    response.writeHead(500, { "content-type": "text/plain" });
    response.end(error instanceof Error ? error.message : "fixture failure");
  }
});

await new Promise<void>((resolve) => fakeProviderServer.listen(0, "127.0.0.1", resolve));
const address = fakeProviderServer.address();
assert.ok(address && typeof address === "object");

const storageRoot = mkdtempSync(join(tmpdir(), "marinara-briefing-finalization-"));
const previousStorageRoot = process.env.FILE_STORAGE_DIR;
process.env.FILE_STORAGE_DIR = storageRoot;
const db = await createFileNativeDB();

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

async function seedCharacter(characterId: string, latestBriefing: string | null): Promise<void> {
  await db.insert(characters).values({
    id: characterId,
    data: JSON.stringify({ name: "Fixture Character" }),
    comment: "",
    avatarPath: null,
    spriteFolderPath: null,
    embedding: null,
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
  });
  await db.insert(characterBriefings).values({
    characterId,
    generationConnectionId: connectionId,
    sourceTemplate,
    latestBriefing,
    latestGeneratedAt: latestBriefing ? "2026-09-04T00:00:00.000Z" : null,
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
  });
}

try {
  await db.insert(apiConnections).values({
    id: connectionId,
    name: "Fixture OpenAI",
    provider: "openai",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKeyEncrypted: "",
    model: "gpt-5",
    defaultParameters: JSON.stringify({ reasoningEffort: "high" }),
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
  });
  await seedCharacter(successCharacterId, previousBriefing);
  await seedCharacter(invalidCharacterId, previousBriefing);
  await seedCharacter(noToolCharacterId, null);

  const successService = createCharacterBriefingService({ db });
  scenario = "success";
  requestBodies = [];
  const published = await successService.generate(successCharacterId);
  assert.equal(published.latestBriefing, "Before Updated briefing after");
  assert.equal(requestBodies.length, 3, "plain tool follow-up must trigger exactly one final request");
  const firstBody = requestBodies[0]!;
  const followUpBody = requestBodies[1]!;
  const finalBody = requestBodies[2]!;
  assert.equal(Array.isArray(firstBody.tools), true);
  assert.equal(Array.isArray(followUpBody.tools), true);
  assert.equal(finalBody.tools, undefined, "final request must disable tools");
  assert.equal(finalBody.stream, false, "final request must remain non-streaming");
  assert.deepEqual(finalBody.response_format, { type: "json_object" });
  assert.equal(finalBody.reasoning_effort, "high", "final request must retain connection reasoning settings");

  scenario = "invalid-final";
  requestBodies = [];
  const invalidService = createCharacterBriefingService({ db });
  let publishCalls = 0;
  const publishLatest = invalidService.storage.publishLatest;
  invalidService.storage.publishLatest = async (...args) => {
    publishCalls += 1;
    return publishLatest(...args);
  };
  await assert.rejects(invalidService.generate(invalidCharacterId), /invalid replacement/u);
  assert.equal(publishCalls, 0, "invalid final output must not publish");
  assert.equal((await invalidService.storage.get(invalidCharacterId)).latestBriefing, previousBriefing);
  assert.equal(requestBodies.length, 3, "invalid final output must still use one dedicated final request");

  scenario = "no-tool";
  requestBodies = [];
  const noToolResult = await createCharacterBriefingService({ db }).generate(noToolCharacterId);
  assert.equal(noToolResult.latestBriefing, "Before Direct result after");
  assert.equal(requestBodies.length, 1, "a tool-free first response keeps the existing direct terminal path");
} finally {
  await db._fileStore.close();
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_DIR;
  else process.env.FILE_STORAGE_DIR = previousStorageRoot;
  rmSync(storageRoot, { recursive: true, force: true });
  await closeServer(fakeProviderServer);
}

console.info("Character Briefing finalization regression passed.");
