// Cross-chat Conversation awareness: what a character knows from its other Conversations today.
import type { WrapFormat } from "@marinara-engine/shared";
import type { DB } from "../../db/connection.js";
import { compileCurrentDaySources, listAutomaticConversationSources } from "./current-day-context.service.js";

/**
 * Build the Awareness block for a Conversation: every visible message of the current logical day from each other
 * Conversation that shares one of `characterIds`. `excludedChatIds` are read elsewhere in the prompt.
 */
export async function buildAwarenessBlock(
  db: DB,
  currentChatId: string,
  characterIds: string[],
  wrapFormat: WrapFormat = "xml",
  excludedChatIds: readonly string[] = [],
): Promise<string | null> {
  if (characterIds.length === 0) return null;
  const sources = (await listAutomaticConversationSources(db, currentChatId, characterIds)).filter(
    (source) => !excludedChatIds.includes(source.id),
  );
  return compileCurrentDaySources({ db, sources, wrapFormat, explicit: false });
}
