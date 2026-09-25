import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { characters } from "../../packages/server/src/db/schema/index.js";
import { createFileNativeDB } from "../../packages/server/src/db/file-backed-store.js";
import { createCharacterDailyMemoryFormationService } from "../../packages/server/src/services/character-daily-memories/formation.service.js";
import { createCharacterDailyMemoriesStorage } from "../../packages/server/src/services/storage/character-daily-memories.storage.js";

const storageDir = mkdtempSync(join(process.cwd(), ".cr075-character-memory-promotion-"));
process.env.FILE_STORAGE_DIR = storageDir;
let closeStore: (() => Promise<void>) | undefined;

try {
  const db = await createFileNativeDB();
  closeStore = () => db._fileStore.close();
  const storage = createCharacterDailyMemoriesStorage(db);
  const characterId = "cr075-character";
  const timestamp = "2026-09-25T00:00:00.000Z";
  let daySequence = 0;

  await db.insert(characters).values({
    id: characterId,
    data: JSON.stringify({ name: "CR075 Character" }),
    comment: "",
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  const createDayAndRuns = async (oldStatus: "complete" | "failed") => {
    daySequence += 1;
    const windowEndAt = `2026-09-25T04:${String(daySequence).padStart(2, "0")}:00.000Z`;
    const day = await storage.createDay(
      characterId,
      {
        dayKey: "2026-09-24",
        windowStartAt: timestamp,
        windowEndAt,
        handoverTime: "04:00",
      },
      oldStatus,
    );
    const oldRun = await storage.createRun({ dayId: day.id, kind: "scheduled", status: oldStatus }, characterId);
    await storage.setActiveRun(day.id, oldRun.id, oldStatus, characterId);
    return { day, oldRun };
  };

  // Reproduces the reported state: the day points at a failed run, while its
  // replacement has finalized successfully and must become the active run.
  const failedDay = await createDayAndRuns("failed");
  const successfulReplacement = await storage.createRun({ dayId: failedDay.day.id, kind: "regenerate" }, characterId);
  await storage.updateRun(successfulReplacement.id, { status: "complete", completedAt: timestamp }, characterId);
  await storage.createMemory(
    {
      characterId,
      dayId: failedDay.day.id,
      runId: successfulReplacement.id,
      origin: "formed",
      text: "Replacement memory",
      importance: 3,
    },
    characterId,
  );
  const promoted = await storage.promoteFinalizedRun(
    failedDay.day.id,
    failedDay.oldRun.id,
    successfulReplacement.id,
    characterId,
  );
  assert.equal(promoted?.activeRunId, successfulReplacement.id, "completed replacement becomes active");
  assert.equal(promoted?.status, "complete", "day status follows the promoted run");
  assert.deepEqual(
    (await storage.listMemories(characterId, { dayId: failedDay.day.id, activeOnly: true })).map(({ runId }) => runId),
    [successfulReplacement.id],
    "active-only memory reads return the replacement run's memories",
  );

  const emptyDay = await createDayAndRuns("complete");
  const emptyReplacement = await storage.createRun({ dayId: emptyDay.day.id, kind: "regenerate" }, characterId);
  await storage.updateRun(emptyReplacement.id, { status: "empty", completedAt: timestamp }, characterId);
  const promotedEmpty = await storage.promoteFinalizedRun(
    emptyDay.day.id,
    emptyDay.oldRun.id,
    emptyReplacement.id,
    characterId,
  );
  assert.equal(promotedEmpty?.activeRunId, emptyReplacement.id, "empty replacement becomes active");
  assert.equal(promotedEmpty?.status, "empty", "empty status is synchronized to the day");

  const noPredecessorDay = await storage.createDay(characterId, {
    dayKey: "2026-09-24",
    windowStartAt: timestamp,
    windowEndAt: "2026-09-25T04:10:00.000Z",
    handoverTime: "04:00",
  });
  const noPredecessorReplacement = await storage.createRun(
    { dayId: noPredecessorDay.id, kind: "regenerate" },
    characterId,
  );
  await storage.updateRun(noPredecessorReplacement.id, { status: "complete" }, characterId);
  const promotedWithoutPredecessor = await storage.promoteFinalizedRun(
    noPredecessorDay.id,
    null,
    noPredecessorReplacement.id,
    characterId,
  );
  assert.equal(
    promotedWithoutPredecessor?.activeRunId,
    noPredecessorReplacement.id,
    "completed replacement can be promoted when no run was previously active",
  );

  for (const replacementStatus of ["failed", "partial"] as const) {
    const attemptedDay = await createDayAndRuns("complete");
    const failedReplacement = await storage.createRun({ dayId: attemptedDay.day.id, kind: "regenerate" }, characterId);
    await storage.updateRun(failedReplacement.id, { status: replacementStatus }, characterId);
    const result = await storage.promoteFinalizedRun(
      attemptedDay.day.id,
      attemptedDay.oldRun.id,
      failedReplacement.id,
      characterId,
    );
    assert.equal(result, null, `${replacementStatus} replacement is not promoted`);
    const currentDay = await storage.getDay(attemptedDay.day.id, characterId);
    assert.equal(
      currentDay?.activeRunId,
      attemptedDay.oldRun.id,
      `${replacementStatus} leaves old active run in place`,
    );
    assert.equal(currentDay?.status, "complete", `${replacementStatus} preserves old day status`);
  }

  const competingDay = await createDayAndRuns("failed");
  const firstReplacement = await storage.createRun({ dayId: competingDay.day.id, kind: "regenerate" }, characterId);
  const secondReplacement = await storage.createRun({ dayId: competingDay.day.id, kind: "regenerate" }, characterId);
  await storage.updateRun(firstReplacement.id, { status: "complete" }, characterId);
  await storage.updateRun(secondReplacement.id, { status: "complete" }, characterId);
  assert.ok(
    await storage.promoteFinalizedRun(competingDay.day.id, competingDay.oldRun.id, firstReplacement.id, characterId),
    "first competing promotion succeeds",
  );
  assert.equal(
    await storage.promoteFinalizedRun(competingDay.day.id, competingDay.oldRun.id, secondReplacement.id, characterId),
    null,
    "second promotion cannot replace a run after the predecessor pointer changed",
  );
  assert.equal((await storage.getDay(competingDay.day.id, characterId))?.activeRunId, firstReplacement.id);

  const cleanupFailureDay = await createDayAndRuns("failed");
  const service = createCharacterDailyMemoryFormationService({ db, storage });
  service.runCharacterMemoryDay = async (runId, requestedCharacterId) => {
    const run = await storage.getRun(runId, requestedCharacterId);
    assert.ok(run, "replacement run exists during formation");
    await storage.updateRun(runId, { status: "complete", completedAt: timestamp }, requestedCharacterId);
    await storage.createMemory(
      {
        characterId,
        dayId: cleanupFailureDay.day.id,
        runId,
        origin: "formed",
        text: "Memory remains active after old-run cleanup fails",
        importance: 4,
      },
      characterId,
    );
    return storage.getDay(cleanupFailureDay.day.id, requestedCharacterId);
  };
  const originalDeleteRun = storage.deleteRun;
  storage.deleteRun = async () => {
    throw new Error("simulated cleanup failure");
  };
  let cleanupFailureResult;
  try {
    cleanupFailureResult = await service.regenerateCharacterMemoryDay(cleanupFailureDay.day.id, characterId);
  } finally {
    storage.deleteRun = originalDeleteRun;
  }
  assert.ok(cleanupFailureResult, "cleanup failure does not reject regeneration");
  assert.notEqual(cleanupFailureResult.activeRunId, cleanupFailureDay.oldRun.id);
  assert.equal(cleanupFailureResult.status, "complete", "successful regeneration response has refreshed day status");
  const cleanupFailureActiveMemories = await storage.listMemories(characterId, {
    dayId: cleanupFailureDay.day.id,
    activeOnly: true,
  });
  assert.equal(cleanupFailureActiveMemories.length, 1, "replacement memory remains available after cleanup failure");
  assert.equal(
    (await storage.getRun(cleanupFailureDay.oldRun.id, characterId)) !== null,
    true,
    "failed cleanup leaves the superseded run intact",
  );

  const formationSource = readFileSync(
    new URL("../../packages/server/src/services/character-daily-memories/formation.service.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    formationSource,
    /runCharacterMemoryDay\(run\.id, characterId, \{ activate: false \}\);\s*const promoted = await storage\.promoteFinalizedRun\(day\.id, oldRunId, run\.id, characterId\)/u,
    "regeneration promotes from persisted finalized run status rather than the returned old day status",
  );
  assert.match(
    formationSource,
    /catch \(error\)\s*\{\s*logger\.warn\([\s\S]*stage: "superseded-run-cleanup"[\s\S]*error: \{ type: error instanceof Error \? error\.name : typeof error \}/u,
    "post-promotion cleanup failure is logged without its free-form message",
  );

  console.info("Character Daily Memory regeneration promotion regressions passed.");
} finally {
  try {
    await closeStore?.();
  } finally {
    rmSync(storageDir, { recursive: true, force: true });
  }
}
