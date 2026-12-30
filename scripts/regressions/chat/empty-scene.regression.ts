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
const { chatContextSources } = await import("../../../packages/server/src/db/schema/index.js");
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
    { ...empty, prompt: 42 },
    { ...empty, promptPreferences: { pov: "sideways", tense: "past" } },
    { ...empty, participantCharacterIds: ["not-in-chat"] },
  ])
    assert.equal((await send("POST", "/api/scene/create", invalid)).statusCode, 400);

  // A scene that fails half way leaves no chat behind and does not lock its Conversation.
  const originBefore = await api("GET", `/api/chats/${origin.id}`);
  const chatCount = (await api("GET", "/api/chats")).length;
  const transaction = app.db.transaction.bind(app.db);
  app.db.transaction = ((run: (tx: typeof app.db) => Promise<unknown>) =>
    transaction((tx) =>
      run(
        new Proxy(tx, {
          get: (target, key) =>
            key === "insert"
              ? (table: unknown) => {
                  if (table === chatContextSources) throw new Error("Injected source failure");
                  return target.insert(table as never);
                }
              : Reflect.get(target, key),
        }) as typeof app.db,
      ),
    )) as typeof app.db.transaction;
  assert.equal((await send("POST", "/api/scene/create", empty)).statusCode, 500);
  app.db.transaction = transaction;
  assert.equal((await api("GET", "/api/chats")).length, chatCount, "A failed scene leaves no chat");
  assert.deepEqual((await api("GET", `/api/chats/${origin.id}`)).metadata, originBefore.metadata);

  const created = await api("POST", "/api/scene/create", {
    ...empty,
    prompt: "  A moonlit rooftop  ",
    promptPreferences: { pov: "second_person", tense: "past", extraInstructions: "Keep it slow." },
  });
  assert.equal(created.chatName, "Scene");
  const scene = await api("GET", `/api/chats/${created.chatId}`);
  assert.equal(scene.mode, "roleplay");
  assert.deepEqual(scene.characterIds, ids, "An empty scene keeps the Conversation's characters");
  assert.equal(scene.personaId, persona.id);
  assert.equal(scene.connectedChatId, origin.id);
  assert.equal(scene.metadata.sceneStatus, "active");
  assert.equal(scene.metadata.sceneOriginChatId, origin.id);
  assert.equal(
    scene.metadata.sceneSystemPrompt,
    [
      "User-provided scene direction:",
      "A moonlit rooftop",
      "",
      "User scene-writing preferences:",
      "- POV: Second Person",
      "- Tense: Past",
      "- Extra instructions: Keep it slow.",
    ].join("\n"),
    "The user's own words become the editable instructions, unchanged",
  );
  const sourcesOf = async (chatId: string) =>
    (await api("GET", `/api/chats/${chatId}/context-sources`)).map(
      (source: { sourceChatId: string }) => source.sourceChatId,
    );
  assert.deepEqual(await sourcesOf(scene.id), [origin.id], "A scene reads its Conversation");
  for (const key of ["sceneDescription", "sceneScenario", "sceneRelationshipHistory", "sceneConversationContext"])
    assert.equal(key in scene.metadata, false, `An empty scene has no generated ${key}`);
  assert.deepEqual(await api("GET", `/api/chats/${scene.id}/messages`), [], "An empty scene has no messages");
  assert.equal((await api("GET", `/api/chats/${origin.id}`)).metadata.activeSceneChatId, scene.id);
  assert.equal(
    (await send("POST", "/api/scene/create", empty)).statusCode,
    409,
    "A Conversation still has one active Scene at a time",
  );

  const plannedOrigin = await newOrigin();
  const plannedScene = await api("POST", "/api/scene/create", {
    originChatId: plannedOrigin.id,
    initiatorCharId: ids[1],
    participantCharacterIds: [ids[1]],
    plan: {
      name: "Scene: Library",
      description: "A library.",
      scenario: "Find a book.",
      firstMessage: "Welcome.",
      background: null,
      characterIds: [],
      systemPrompt: "Write a scene.",
      rating: "sfw",
      relationshipHistory: "Friends.",
      participationGuide: "",
    },
  });
  const plannedChat = await api("GET", `/api/chats/${plannedScene.chatId}`);
  assert.equal("sceneConversationContext" in plannedChat.metadata, false, "The Conversation is read live, not copied");
  assert.equal(plannedChat.metadata.sceneScenario, "Find a book.");
  assert.equal((await api("GET", `/api/chats/${plannedChat.id}/messages`)).at(-1).content, "Welcome.");
  assert.deepEqual(await sourcesOf(plannedChat.id), [plannedOrigin.id]);
  const clone = await api("POST", "/api/scene/fork", { sceneChatId: plannedChat.id, mode: "clone" });
  assert.deepEqual(await sourcesOf(clone.chatId), [plannedOrigin.id], "A cloned scene keeps its source chats");

  // A Game is a source chat like a Conversation.
  const game = await api("POST", "/api/chats", { name: "Game", mode: "game", characterIds: ids });
  const gameScene = await api("POST", "/api/scene/create", {
    originChatId: game.id,
    initiatorCharId: null,
    plan: { name: "Tower", description: "A tower.", firstMessage: "Look up.", systemPrompt: "Write a scene." },
  });
  const gameSceneChat = await api("GET", `/api/chats/${gameScene.chatId}`);
  assert.equal("sceneConversationContext" in gameSceneChat.metadata, false);
  assert.deepEqual(await sourcesOf(gameSceneChat.id), [game.id]);
  console.log("Empty scenes start linked and without generated content.");
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
