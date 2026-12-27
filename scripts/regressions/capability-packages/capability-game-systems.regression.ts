// Capability API 1.838: an Experience that replaces the Game Master's checks and reputation.
// Pinned here: who owns what (the installed manifest, whatever state the package's code is in), what the
// narrator is taught, what happens to a built-in tag written from habit, and which reply a tool call is for.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "marinara-game-systems-"));
process.env.DATA_DIR = dataDir;
process.env.FILE_STORAGE_DIR = join(dataDir, "file-storage");
process.env.MARINARA_FILE_STORAGE_DIR = process.env.FILE_STORAGE_DIR;

const packagesRoot = join(dataDir, "capability-packages");
mkdirSync(packagesRoot, { recursive: true });

const manifest = (overrides: Record<string, unknown> = {}, surface: Record<string, unknown> = {}) => ({
  schemaVersion: 2,
  capabilityApi: { major: 1, minor: 838 },
  builtAgainst: { engineVersion: "2.5.3", engineCommit: "0".repeat(40) },
  id: "my-checks",
  name: "My checks",
  version: "1.0.0",
  description: "Game systems fixture.",
  engine: { min: "2.5.0", maxExclusive: "3.0.0" },
  kind: ["agent"],
  entrypoints: { agents: "agents.json", server: "server.mjs", client: "client.js" },
  contributions: {
    slots: ["game-surface"],
    gameSurface: {
      provides: { checks: { tool: "check" }, reputation: true },
      keepOnScreen: ["map", "party"],
      ...surface,
    },
  },
  files: ["agents.json", "server.mjs", "client.js"].map((path) => ({ path, sha256: "a".repeat(64), bytes: 1 })),
  permissions: ["prompt-context", "tools", "ui"],
  restartRequired: true,
  ...overrides,
});

function install(status: string, value: unknown = manifest()) {
  writeFileSync(
    join(packagesRoot, "installed.json"),
    JSON.stringify({
      schemaVersion: 1,
      packages: value
        ? [
            {
              id: "my-checks",
              version: "1.0.0",
              manifest: value,
              installedAt: "2026-12-27T00:00:00.000Z",
              status,
              error: null,
              legacy: false,
            },
          ]
        : [],
    }),
  );
}

const { capabilityPackageManifestSchema } =
  await import("../../../packages/shared/src/schemas/capability-package.schema.js");
const systems =
  await import("../../../packages/server/src/services/capability-packages/capability-game-systems.service.js");
const { collectCapabilityPromptContext, registerCapabilityPromptContext } =
  await import("../../../packages/server/src/services/capability-packages/capability-prompt-context.service.js");
const { registerCapabilityTool } =
  await import("../../../packages/server/src/services/capability-packages/capability-tool-registry.service.js");
const { executeToolCalls } = await import("../../../packages/server/src/services/tools/tool-executor.js");
const { buildGmFormatReminder, buildGmSceneState, buildSetupPrompt } =
  await import("../../../packages/server/src/services/game/gm-prompts.js");
const { buildPartySystemPrompt } = await import("../../../packages/server/src/services/game/party-prompts.js");

try {
  // ── The declaration ──
  const issues = (value: unknown) => {
    const parsed = capabilityPackageManifestSchema.safeParse(value);
    return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
  };
  assert.deepEqual(issues(manifest()), []);
  assert.ok(
    issues(manifest({ capabilityApi: { major: 1, minor: 837 } })).includes("contributions.gameSurface.provides"),
  );
  assert.ok(issues(manifest({ permissions: ["ui"] })).includes("contributions.gameSurface.provides.checks"));
  assert.ok(issues(manifest({}, { keepOnScreen: ["everything"] })).length > 0);

  // ── Ownership follows the installed manifest ──
  const game = { gameExperienceId: "my-checks" };
  const owned = { packageId: "my-checks", checksTool: "my_checks_check", reputation: true };
  for (const status of ["active", "restart-required", "error"]) {
    install(status);
    assert.deepEqual(await systems.resolveExperienceGameSystems(game), owned, `${status} keeps ownership`);
  }
  writeFileSync(join(packagesRoot, "installed.json"), "{ not json");
  assert.deepEqual(await systems.resolveExperienceGameSystems(game), owned, "an unreadable list changes no game");
  const none = { packageId: null, checksTool: null, reputation: false };
  assert.deepEqual(await systems.resolveExperienceGameSystems({}), none, "another game keeps the Engine's systems");
  install("active", manifest({}, { provides: undefined, keepOnScreen: undefined }));
  assert.deepEqual(await systems.resolveExperienceGameSystems(game), none, "an Experience that declares nothing");
  install("active", null);
  assert.deepEqual(await systems.resolveExperienceGameSystems(game), none, "uninstalling hands the systems back");
  install("active");

  // ── Only the game's own Experience supplies the wording ──
  const release = registerCapabilityPromptContext("my-checks", async (request) => ({
    provides: {
      checks: { instructions: " Use my check tool. ", status: `Now: ${request.turn?.replyKey ?? "preview"}` },
    },
  }));
  const releaseOther = registerCapabilityPromptContext("other", async () => ({
    provides: { checks: { instructions: "Wrong package" } },
  }));
  const collected = await collectCapabilityPromptContext({ chatId: "c", chatMeta: game, mode: "game" });
  assert.deepEqual(collected.provides, { checks: { instructions: "Use my check tool.", status: "Now: preview" } });
  assert.deepEqual((await collectCapabilityPromptContext({ chatId: "c", chatMeta: {}, mode: "game" })).provides, {});
  release();
  releaseOther();

  // ── What the narrator is taught ──
  type Reminder = Parameters<typeof buildGmFormatReminder>[0];
  const turn = (overrides: Partial<Reminder> = {}): Reminder => ({
    turnNumber: 3,
    gameActiveState: "exploration",
    sessionNumber: 1,
    gameTime: "Day 1",
    partyNames: ["Mira"],
    playerName: "Rook",
    ...overrides,
  });
  const builtInDice = /skill_check|\[dice:|\[\[roll:|roll_dice|\[branch|on success|check tag|d20|\bDC\b/iu;
  const checks = { tool: "my_checks_check", instructions: "- USE MY CHECK TOOL.", status: "MIRA NOW: 4" };
  for (const oneRequestDice of [true, false])
    for (const playerDiceRollSubmitted of [true, false])
      for (const storyStyle of [undefined, "gentle"] as const)
        for (const given of [checks, { tool: checks.tool }]) {
          const context = turn({
            oneRequestDice,
            playerDiceRollSubmitted,
            storyStyle,
            rollDiceToolAttached: true,
            dicePoolMode: true,
            dicePoolBlock: "POOL d20 14",
            experienceProvidedSystems: { reputation: true, checks: given },
          });
          for (const part of ["whole", "stable", "turn"] as const) {
            const text = buildGmFormatReminder({ ...context, part });
            assert.doesNotMatch(text, builtInDice, `${part} teaches built-in dice`);
            assert.doesNotMatch(text, /\[reputation/iu);
          }
          const stable = buildGmFormatReminder({ ...context, part: "stable" });
          const now = buildGmFormatReminder({ ...context, part: "turn" });
          assert.equal(stable.includes(checks.instructions), given === checks);
          assert.equal(now.includes(checks.status), given === checks);
          assert.ok(!stable.includes(checks.status), "values that change stay out of the cached part");
          assert.match(now, /the my_checks_check tool before the outcome of every uncertain attempt/u);
        }
  // Nothing declared: the same bytes as a game without an Experience.
  for (const part of ["whole", "stable", "turn"] as const)
    assert.equal(
      buildGmFormatReminder({ ...turn({ experienceProvidedSystems: { reputation: false, checks: undefined } }), part }),
      buildGmFormatReminder({ ...turn(), part }),
    );
  assert.match(buildGmFormatReminder(turn()), builtInDice);

  const npcs = [{ id: "n", name: "Mira", description: "", location: "Inn", reputation: 30, met: true, notes: [] }];
  assert.match(buildGmSceneState({ npcs } as never), /rep 30/u);
  assert.doesNotMatch(buildGmSceneState({ npcs, experienceOwnsReputation: true } as never), /rep 30/u);
  assert.match(buildSetupPrompt({}), /Party member bonds/u);
  assert.doesNotMatch(buildSetupPrompt({ experienceOwnsReputation: true }), /Party member bonds|for bonds/u);
  assert.match(buildSetupPrompt({ experienceOwnsReputation: true }), /do NOT create widgets for them/u);
  const party = { partyCards: [], playerName: "Rook", gameActiveState: "dialogue" };
  assert.match(buildPartySystemPrompt(party as never), /\[reputation:/u);
  assert.doesNotMatch(buildPartySystemPrompt({ ...party, experienceOwnsReputation: true } as never), /\[reputation:/u);

  // ── Built-in tags written from habit ──
  const habit = [
    "You lean in.",
    '[skill_check: skill="Charm" dc="12"]',
    'The axe deals [[roll: 2d6+3]] damage. [Mira] [main] [smile]: "Hi."',
    'She nods [dice: 1d20 = 14 (14)] slowly. [reputation: npc="Mira" action="helped"]',
    '  [choices: "A"|"B"]',
  ].join("\n");
  assert.equal(
    systems.stripReplacedSystemTags(habit, owned),
    [
      "You lean in.",
      'The axe deals damage. [Mira] [main] [smile]: "Hi."',
      "She nods slowly.",
      '  [choices: "A"|"B"]',
    ].join("\n"),
  );
  assert.equal(systems.stripReplacedSystemTags(habit, none), habit);
  assert.ok(systems.hasOutcomeFork("[branch: a]\n[on success] Yes.\n[on failure] No.\n[/branch]"));
  assert.ok(!systems.hasOutcomeFork("The river branches here, on success or failure."));

  // ── Which reply a call is for ──
  const reference = (extra: Record<string, unknown> = {}) =>
    systems.buildCapabilityTurnReference({ chatId: "c", lastMessageId: "m1", ...extra });
  assert.equal(reference().replyKey, reference().replyKey, "a retried reply keeps its key");
  assert.notEqual(reference().attemptId, reference().attemptId, "and every attempt has its own id");
  assert.notEqual(reference().replyKey, reference({ regenerateMessageId: "m1" }).replyKey);
  const before = reference({ regenerateMessageId: "m1" }).replyKey;
  systems.noteExperienceReplySaved("c");
  assert.notEqual(reference({ regenerateMessageId: "m1" }).replyKey, before, "writing it again is a new attempt");
  let seen: unknown;
  const releaseTool = registerCapabilityTool("my-checks", {
    name: "check",
    description: "Check.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    handler: (_args, call) => {
      seen = call.turn;
      return { ok: true };
    },
  });
  const capabilityTurn = reference({ regenerateMessageId: "m9" });
  const [result] = await executeToolCalls(
    [{ id: "1", type: "function", function: { name: "my_checks_check", arguments: "{}" } }],
    { chatId: "c", capabilityTurn },
  );
  assert.equal(result?.success, true);
  assert.deepEqual(seen, capabilityTurn);
  releaseTool();

  assert.deepEqual(systems.splitExperienceCheckResult('{"result":"success","details":{"roll":14}}'), {
    saved: { result: "success", details: { roll: 14 } },
    shown: '{"result":"success"}',
  });
  assert.deepEqual(systems.splitExperienceCheckResult("plain"), { saved: "plain", shown: "plain" });
  console.log("capability game systems regression passed");
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}
