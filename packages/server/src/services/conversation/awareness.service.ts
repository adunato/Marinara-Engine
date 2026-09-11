// Cross-chat Conversation awareness. CR059 resolves the complete current
// logical day for every eligible peer instead of scanning temporal keywords or
// applying the former fixed token budget.

import type { WrapFormat } from "@marinara-engine/shared";
import type { DB } from "../../db/connection.js";
import { compileCurrentDaySources, listAutomaticConversationSources } from "./current-day-context.service.js";

/**
 * Build automatic Conversation awareness for a target chat.
 * The legacy arguments remain accepted so existing generation call sites keep
 * their interface; CR059 intentionally ignores the message and budget values.
 */
export async function buildAwarenessBlock(
  db: DB,
  currentChatId: string,
  characterIds: string[],
  _characterNames: Map<string, string>,
  _userName: string,
  _userMessage: string,
  _maxTokenEstimate = 1500,
  _timeZone?: string,
  wrapFormat: WrapFormat = "xml",
): Promise<string | null> {
  if (characterIds.length === 0) return null;
  const sources = await listAutomaticConversationSources(db, currentChatId, characterIds);
  return compileCurrentDaySources({ db, sources, wrapFormat, explicit: false });
}
