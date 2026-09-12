import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { characterBriefingPatchSchema } from "../../packages/shared/src/schemas/character-briefing.schema.js";
import { createFileNativeDB } from "../../packages/server/src/db/file-backed-store.js";
import { characterBriefings, characters } from "../../packages/server/src/db/schema/index.js";
import { appendCharacterBriefingContext } from "../../packages/server/src/services/generation/character-briefing-context.js";
import { createCharacterBriefingsStorage } from "../../packages/server/src/services/storage/character-briefings.storage.js";

const storageRoot = mkdtempSync(join(tmpdir(), "marinara-character-briefing-injection-"));
const previousStorageRoot = process.env.FILE_STORAGE_DIR;
process.env.FILE_STORAGE_DIR = storageRoot;
const db = await createFileNativeDB();
const timestamp = "2026-09-11T00:00:00.000Z";

try {
  await db.insert(characters).values([
    {
      id: "legacy",
      data: JSON.stringify({ name: "Legacy" }),
      comment: "",
      avatarPath: null,
      spriteFolderPath: null,
      embedding: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    {
      id: "disabled",
      data: JSON.stringify({ name: "Disabled" }),
      comment: "",
      avatarPath: null,
      spriteFolderPath: null,
      embedding: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ]);
  await db.insert(characterBriefings).values([
    {
      characterId: "legacy",
      generationConnectionId: null,
      sourceTemplate: "source",
      latestBriefing: "Legacy briefing",
      latestGeneratedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    {
      characterId: "disabled",
      generationConnectionId: null,
      sourceTemplate: "source",
      latestBriefing: "Disabled briefing",
      latestGeneratedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
      injectionEnabled: "false",
    },
  ]);

  const storage = createCharacterBriefingsStorage(db);
  assert.equal((await storage.get("legacy")).injectionEnabled, true, "legacy rows default to enabled");
  assert.equal((await storage.get("disabled")).injectionEnabled, false);

  const edited = await storage.saveConfiguration("legacy", {
    latestBriefing: "First line\nSecond line",
    injectionEnabled: false,
  });
  assert.equal(edited.latestBriefing, "First line\nSecond line");
  assert.equal(edited.injectionEnabled, false);
  assert.equal(edited.sourceTemplate, "source");
  assert.equal(edited.latestGeneratedAt, timestamp, "manual saves preserve generation metadata");
  assert.equal((await storage.get("legacy")).latestBriefing, "First line\nSecond line");

  const toggleOnly = await storage.saveConfiguration("legacy", { injectionEnabled: true });
  assert.equal(toggleOnly.latestBriefing, "First line\nSecond line", "omitted text is preserved");
  assert.equal(toggleOnly.injectionEnabled, true);
  const cleared = await storage.saveConfiguration("legacy", { latestBriefing: "" });
  assert.equal(cleared.latestBriefing, "", "explicit empty text clears the briefing");
  assert.equal(cleared.latestGeneratedAt, timestamp);

  assert.equal(
    characterBriefingPatchSchema.parse({ latestBriefing: "line 1\nline 2", injectionEnabled: false }).latestBriefing,
    "line 1\nline 2",
  );
  assert.throws(() => characterBriefingPatchSchema.parse({ injectionEnabled: "false" }), /Expected boolean/u);
  assert.throws(() => characterBriefingPatchSchema.parse({}), /At least one/u);

  await storage.saveConfiguration("legacy", { latestBriefing: "First line\nSecond line", injectionEnabled: true });
  const enabledMessages = [{ role: "system" as const, content: "prompt" }];
  await appendCharacterBriefingContext(db, enabledMessages, [{ id: "legacy", name: "Legacy" }]);
  assert.equal(
    enabledMessages[1]?.content,
    "<character_briefings>\nCharacter Briefing for Legacy (ID: legacy):\nFirst line\nSecond line\n</character_briefings>",
  );

  const disabledMessages = [{ role: "system" as const, content: "prompt" }];
  await appendCharacterBriefingContext(db, disabledMessages, [{ id: "disabled", name: "Disabled" }]);
  assert.equal(disabledMessages.length, 1, "disabled briefings are not injected");
} finally {
  await db._fileStore.close();
  if (previousStorageRoot === undefined) delete process.env.FILE_STORAGE_DIR;
  else process.env.FILE_STORAGE_DIR = previousStorageRoot;
  rmSync(storageRoot, { recursive: true, force: true });
}

console.info("Character Briefing injection regression passed.");
