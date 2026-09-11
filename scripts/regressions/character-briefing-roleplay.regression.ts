import assert from "node:assert/strict";
import { readFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createFileNativeDB } from "../../packages/server/src/db/file-backed-store.js";
import { characterBriefings, characters } from "../../packages/server/src/db/schema/index.js";
import { appendCharacterBriefingContext } from "../../packages/server/src/services/generation/character-briefing-context.js";

const storageRoot = mkdtempSync(join(tmpdir(), "marinara-character-briefing-roleplay-"));
const previousStorageRoot = process.env.FILE_STORAGE_DIR;
process.env.FILE_STORAGE_DIR = storageRoot;
const db = await createFileNativeDB();

const timestamp = "2026-09-10T00:00:00.000Z";
const characterRows = [
  ["target-a", "Avery"],
  ["target-b", "Blair"],
  ["empty", "Empty"],
  ["non-target", "Not Target"],
] as const;

try {
  for (const [id, name] of characterRows) {
    await db.insert(characters).values({
      id,
      data: JSON.stringify({ name }),
      comment: "",
      avatarPath: null,
      spriteFolderPath: null,
      embedding: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
  }
  await db.insert(characterBriefings).values([
    {
      characterId: "target-a",
      generationConnectionId: null,
      sourceTemplate: "fixture",
      latestBriefing: "Avery briefing",
      latestGeneratedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    {
      characterId: "target-b",
      generationConnectionId: null,
      sourceTemplate: "fixture",
      latestBriefing: "Blair briefing",
      latestGeneratedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    {
      characterId: "empty",
      generationConnectionId: null,
      sourceTemplate: "fixture",
      latestBriefing: "   ",
      latestGeneratedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    {
      characterId: "non-target",
      generationConnectionId: null,
      sourceTemplate: "fixture",
      latestBriefing: "Non-target briefing",
      latestGeneratedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ]);

  const individualMessages = [{ role: "system" as const, content: "Roleplay prompt" }];
  await appendCharacterBriefingContext(db, individualMessages, [
    { id: "target-a", name: "Avery" },
    { id: "target-a", name: "Avery" },
    { id: "empty", name: "Empty" },
    { id: "missing", name: "Missing" },
  ]);
  assert.equal(individualMessages.length, 2, "one applicable target should add one briefing block");
  assert.equal(
    individualMessages[1]?.content,
    "<character_briefings>\nCharacter Briefing for Avery (ID: target-a):\nAvery briefing\n</character_briefings>",
  );
  assert.equal(individualMessages.filter((message) => message.content.includes("target-a")).length, 1);
  assert.equal(
    individualMessages.some((message) => message.content.includes("Empty")),
    false,
  );
  assert.equal(
    individualMessages.some((message) => message.content.includes("Missing")),
    false,
  );

  const mergedMessages = [{ role: "system" as const, content: "Roleplay prompt" }];
  await appendCharacterBriefingContext(db, mergedMessages, [
    { id: "target-b", name: "Blair" },
    { id: "target-a", name: "Avery" },
    { id: "target-b", name: "Blair" },
  ]);
  assert.equal(mergedMessages.length, 2, "merged Roleplay should add one combined briefing block");
  const mergedBlock = mergedMessages[1]?.content ?? "";
  assert.equal(mergedBlock.indexOf("Blair briefing") < mergedBlock.indexOf("Avery briefing"), true);
  assert.equal(mergedBlock.match(/Character Briefing for Blair \(ID: target-b\):/g)?.length, 1);
  assert.equal(mergedBlock.match(/Character Briefing for Avery \(ID: target-a\):/g)?.length, 1);
  assert.equal(mergedBlock.includes("Non-target briefing"), false);

  const emptyMessages = [{ role: "system" as const, content: "Roleplay prompt" }];
  await appendCharacterBriefingContext(db, emptyMessages, [
    { id: "empty", name: "Empty" },
    { id: "missing", name: "Missing" },
  ]);
  assert.equal(emptyMessages.length, 1, "empty or missing briefings must not add prompt content");

  const routeSource = readFileSync(
    fileURLToPath(new URL("../../packages/server/src/routes/generate.routes.ts", import.meta.url)),
    "utf8",
  );
  const roleplayInjectionStart = routeSource.indexOf('if (chatMode === "roleplay" && !input.impersonate)');
  const providerPreparationStart = routeSource.indexOf("const preparedMessagesForGen", roleplayInjectionStart);
  assert.ok(roleplayInjectionStart >= 0, "Roleplay generation must invoke Character Briefing context");
  assert.ok(
    providerPreparationStart > roleplayInjectionStart,
    "Roleplay briefing must be added before provider preparation",
  );
  assert.match(
    routeSource.slice(roleplayInjectionStart, providerPreparationStart),
    /appendCharacterBriefingContext[\s\S]*briefingTargetIds/u,
    "Roleplay briefing injection must use the resolved target IDs",
  );
  assert.match(
    routeSource,
    /if \(chatMode === "conversation"\) \{[\s\S]{0,500}appendCharacterBriefingContext/u,
    "Conversation Character Briefing injection must remain present",
  );
} finally {
  await db._fileStore.close();
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_DIR;
  else process.env.FILE_STORAGE_DIR = previousStorageRoot;
  rmSync(storageRoot, { recursive: true, force: true });
}

console.info("Character Briefing Roleplay regression passed.");
