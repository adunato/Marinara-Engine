import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFileNativeDB } from "../../packages/server/src/db/file-backed-store.js";
import { apiConnections, characterBriefings, characters } from "../../packages/server/src/db/schema/index.js";
import { createCharacterBriefingService } from "../../packages/server/src/services/character-briefing.service.js";
import { StreamProviderError } from "../../packages/server/src/services/llm/stream-provider-error.js";

const characterId = "briefing-stream-error-character";
const connectionId = "briefing-stream-error-connection";
const sourceTemplate = "Before [[Summarize the current situation]] after";
const previousBriefing = "Previously published briefing";
const errorStream = [
  `data: ${JSON.stringify({
    choices: [{ finish_reason: "error" }],
    error: { status: 503, code: "service_unavailable", message: "fixture stream failure" },
  })}`,
  "",
  "data: [DONE]",
  "",
].join("\n");

const fakeProviderServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/event-stream", "X-Request-ID": "briefing-fixture-request" });
  response.end(errorStream);
});
await new Promise<void>((resolve) => fakeProviderServer.listen(0, "127.0.0.1", resolve));
const address = fakeProviderServer.address();
assert.ok(address && typeof address === "object");

const storageRoot = mkdtempSync(join(tmpdir(), "marinara-briefing-stream-error-"));
const previousStorageRoot = process.env.FILE_STORAGE_DIR;
process.env.FILE_STORAGE_DIR = storageRoot;
const db = await createFileNativeDB();

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

try {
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
  await db.insert(apiConnections).values({
    id: connectionId,
    name: "Fixture NanoGPT",
    provider: "nanogpt",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKeyEncrypted: "",
    model: "fixture-glm",
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
  });
  await db.insert(characterBriefings).values({
    characterId,
    generationConnectionId: connectionId,
    sourceTemplate,
    latestBriefing: previousBriefing,
    latestGeneratedAt: "2026-09-04T00:00:00.000Z",
    createdAt: "2026-09-04T00:00:00.000Z",
    updatedAt: "2026-09-04T00:00:00.000Z",
  });

  const service = createCharacterBriefingService({ db });
  let publishCalls = 0;
  const publishLatest = service.storage.publishLatest;
  service.storage.publishLatest = async (...args) => {
    publishCalls += 1;
    return publishLatest(...args);
  };

  await assert.rejects(
    service.generate(characterId),
    (error: unknown) =>
      error instanceof StreamProviderError &&
      error.diagnostic.kind === "stream_terminated_error" &&
      error.diagnostic.status === 503 &&
      error.diagnostic.requestId === "briefing-fixture-request",
  );
  assert.equal(publishCalls, 0, "a failed briefing chain must not publish an empty or partial replacement");
  const state = await service.storage.get(characterId);
  assert.equal(state.latestBriefing, previousBriefing, "the previously published briefing must remain unchanged");
} finally {
  await db._fileStore.close();
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_DIR;
  else process.env.FILE_STORAGE_DIR = previousStorageRoot;
  rmSync(storageRoot, { recursive: true, force: true });
  await closeServer(fakeProviderServer);
}

console.info("Character Briefing streamed provider error publication regression passed.");
