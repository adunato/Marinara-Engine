// /scene makes a linked, empty Scene without asking a model for a plan.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "marinara-empty-scene-"));
process.env.DATA_DIR = dir;
process.env.FILE_STORAGE_DIR = join(dir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.LOG_LEVEL = "silent";
const { buildApp } = await import("../../../packages/server/src/app.js");
const app = await buildApp();
try {
  await app.ready();
  const send = (method: "GET" | "POST" | "PUT", url: string, payload?: object) => app.inject({ method, url, payload });
  const api = async (method: "GET" | "POST" | "PUT", url: string, payload?: object) => {
    const response = await send(method, url, payload);
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const ids: string[] = [];
  for (const name of ["Alice", "Bob"]) ids.push((await api("POST", "/api/characters", { data: { name } })).id);
  const persona = await api("POST", "/api/characters/personas", { name: "Visitor", description: "A visitor." });
  const newOrigin = () =>
    api("POST", "/api/chats", { name: "Origin", mode: "conversation", characterIds: ids, personaId: persona.id });
  const origin = await newOrigin();

  const empty = { intent: "empty", originChatId: origin.id };
  for (const invalid of [
    { ...empty, intent: "other" },
    { ...empty, plan: { name: "Scene" } },
    { ...empty, packageOrigin: { packageId: "noodle", originId: "thread" } },
    { intent: "empty" },
  ])
    assert.equal((await send("POST", "/api/scene/create", invalid)).statusCode, 400);

  const created = await api("POST", "/api/scene/create", empty);
  assert.equal(created.chatName, "Scene");
  const scene = await api("GET", `/api/chats/${created.chatId}`);
  assert.equal(scene.mode, "roleplay");
  assert.deepEqual(scene.characterIds, ids, "An empty scene keeps the Conversation's characters");
  assert.equal(scene.personaId, persona.id);
  assert.equal(scene.connectedChatId, origin.id);
  assert.equal(scene.metadata.sceneStatus, "active");
  assert.equal(scene.metadata.sceneOriginChatId, origin.id);
  for (const key of ["sceneDescription", "sceneScenario", "sceneRelationshipHistory", "sceneConversationContext"])
    assert.equal(key in scene.metadata, false, `An empty scene has no generated ${key}`);
  assert.deepEqual(await api("GET", `/api/chats/${scene.id}/messages`), [], "An empty scene has no messages");
  assert.equal((await api("GET", `/api/chats/${origin.id}`)).metadata.activeSceneChatId, scene.id);
  assert.equal(
    (await send("POST", "/api/scene/create", empty)).statusCode,
    409,
    "A Conversation still has one active Scene at a time",
  );
  console.log("Empty scenes start linked and without generated content.");
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
