import { randomUUID } from "node:crypto";
import type { CapabilityTurnReference } from "./capability-prompt-context.service.js";
import { logger } from "../../lib/logger.js";
import { currentRoomGeneration } from "../multiplayer/generation-policy.js";
import { capabilityPackageManager } from "./package-manager.service.js";
import { qualifyToolName } from "./capability-tool-registry.service.js";

/** The built-in game systems this chat's Experience replaces (`gameSurface.provides`, Capability API 1.838). */
export interface ExperienceGameSystems {
  packageId: string | null;
  /** The tool that decides checks, as the model sees it; null leaves checks and dice to the Engine. */
  checksTool: string | null;
  reputation: boolean;
}

/** One check the Experience decided for a reply, saved on that version of the reply. */
export interface ExperienceCheckRecord {
  tool: string;
  result: unknown;
}

const ENGINE_OWNS_ALL: ExperienceGameSystems = Object.freeze({ packageId: null, checksTool: null, reputation: false });

// What each Experience was last read to replace, for a turn on which the installed list cannot be read.
const lastRead = new Map<string, ExperienceGameSystems>();

/**
 * Read from the installed manifest, never from what the package's code last said, so a package that fails or is
 * slow cannot hand a running game back to the built-in dice. Uninstalling it does.
 */
export async function resolveExperienceGameSystems(chatMeta: Record<string, unknown>): Promise<ExperienceGameSystems> {
  const packageId = typeof chatMeta.gameExperienceId === "string" ? chatMeta.gameExperienceId : "";
  if (!packageId || currentRoomGeneration()) return ENGINE_OWNS_ALL;
  try {
    const provides = await capabilityPackageManager.experienceProvidedSystems(packageId);
    const systems: ExperienceGameSystems = !provides
      ? ENGINE_OWNS_ALL
      : {
          packageId,
          checksTool: provides.checks ? qualifyToolName(packageId, provides.checks.tool) : null,
          reputation: provides.reputation === true,
        };
    lastRead.set(packageId, systems);
    return systems;
  } catch (error) {
    logger.error(error, "[capability/game-systems] Could not read what Experience %s replaces", packageId);
    return lastRead.get(packageId) ?? ENGINE_OWNS_ALL;
  }
}

/**
 * Tools this chat must not be offered: the built-in dice when its Experience decides checks, and the tool any other
 * Experience decides checks with, which means nothing outside that Experience's own games.
 */
export async function withheldGameTools(systems: ExperienceGameSystems): Promise<string[]> {
  const withheld = systems.checksTool ? ["roll_dice"] : [];
  try {
    for (const { packageId, tool } of await capabilityPackageManager.experienceChecksTools()) {
      const name = qualifyToolName(packageId, tool);
      if (name !== systems.checksTool) withheld.push(name);
    }
  } catch (error) {
    logger.error(error, "[capability/game-systems] Could not read which tools belong to other Experiences");
  }
  return withheld;
}

const CHECK_TAG = /\[\[roll:[^\]\n]*\]\]|\[\[roll:[^\]\n]*$|\[(?:dice|skill_check)\b[^\]\n]*\]/gimu;
const REPUTATION_TAG = /\[reputation\b[^\]\n]*\]/giu;
const FORK_TAG = /\[branch:[^\]\n]*\]|\[on (?:success|failure)\]/iu;

function removeTags(content: string, pattern: RegExp): string {
  if (content.search(pattern) < 0) return content;
  return content
    .split("\n")
    .flatMap((line) => {
      const kept = line.replace(pattern, "");
      if (kept === line) return [line];
      const tidy = kept
        .replace(/ {2,}/gu, " ")
        .replace(/ +([.,;:!?])/gu, "$1")
        .trimEnd();
      return tidy.trim() ? [tidy] : [];
    })
    .join("\n");
}

/** A reply that tells both a success and a failure. Nothing was rolled, so neither half can be kept. */
export function hasOutcomeFork(content: string): boolean {
  return FORK_TAG.test(content);
}

/** Drops leftover built-in tags of the systems an Experience replaces. Nothing is rolled or changed for them. */
export function stripReplacedSystemTags(content: string, systems: ExperienceGameSystems): string {
  let next = content;
  if (systems.checksTool) next = removeTags(next, CHECK_TAG);
  if (systems.reputation) next = removeTags(next, REPUTATION_TAG);
  return next;
}

/**
 * A check's result, saved whole with the reply. Its `details`, such as the calculation shown to the player, are
 * left out of what the model reads.
 */
export function splitExperienceCheckResult(result: string): { saved: unknown; shown: string } {
  let saved: unknown;
  try {
    saved = JSON.parse(result);
  } catch {
    return { saved: result, shown: result };
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved) || !("details" in saved)) {
    return { saved, shown: result };
  }
  const { details: _details, ...shown } = saved as Record<string, unknown>;
  return { saved, shown: JSON.stringify(shown) };
}

// How many game replies this process has saved per chat: a reply written after another was saved is a new
// attempt even when the same message is written again, while a retry of a failed one keeps its key.
const savedReplies = new Map<string, number>();

export function noteExperienceReplySaved(chatId: string): void {
  savedReplies.set(chatId, (savedReplies.get(chatId) ?? 0) + 1);
}

export function buildCapabilityTurnReference(input: {
  chatId: string;
  lastMessageId: string | null;
  regenerateMessageId?: string | null;
  continueMessageId?: string | null;
}): CapabilityTurnReference {
  const regenerateMessageId = input.regenerateMessageId || null;
  const continueMessageId = input.continueMessageId || null;
  const target = regenerateMessageId
    ? `regenerate:${regenerateMessageId}`
    : continueMessageId
      ? `continue:${continueMessageId}`
      : `after:${input.lastMessageId ?? "start"}`;
  return {
    replyKey: `${input.chatId}:${target}:${savedReplies.get(input.chatId) ?? 0}`,
    attemptId: randomUUID(),
    regenerateMessageId,
    continueMessageId,
  };
}
