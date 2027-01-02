import { useMemo, useState } from "react";
import { Check, Clock3, Loader2, MessageSquare, Search, X } from "lucide-react";
import { toast } from "sonner";
import type { Chat, ChatMode } from "@marinara-engine/shared";
import { useChatContextSources, useChats, useReplaceChatContextSources } from "../../hooks/use-chats";
import { getConnectedChatDisplayName } from "../../lib/chat-display";
import { cn } from "../../lib/utils";
import { useTranslation as useUiTranslation } from "react-i18next";

type SourceFilter = "all" | Extract<ChatMode, "conversation" | "roleplay" | "game">;
type SourceMode = Exclude<SourceFilter, "all">;
const MAX_SOURCES = 50;

interface ChatContextSourcesPickerProps {
  chatId: string;
  /** A Conversation reads other Conversations only, including days before today. */
  conversationsOnly?: boolean;
}

export function ChatContextSourcesPicker({ chatId, conversationsOnly = false }: ChatContextSourcesPickerProps) {
  const { t: localizeUi } = useUiTranslation();
  const { data: chats = [] } = useChats({ refetchOnMount: false });
  const { data: links = [], isLoading } = useChatContextSources(chatId);
  const replaceSources = useReplaceChatContextSources();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<SourceFilter>("all");
  const selectedIds = useMemo(() => links.map((link) => link.sourceChatId), [links]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const candidates = useMemo(
    () =>
      (chats as Chat[])
        .filter((candidate) => candidate.id !== chatId && ["conversation", "roleplay", "game"].includes(candidate.mode))
        .filter((candidate) => !conversationsOnly || candidate.mode === "conversation")
        .filter((candidate) => filter === "all" || candidate.mode === filter)
        .filter((candidate) =>
          getConnectedChatDisplayName(candidate).toLowerCase().includes(search.trim().toLowerCase()),
        ),
    [chatId, chats, conversationsOnly, filter, search],
  );

  const save = async (sourceChatId: string) => {
    const next = selectedSet.has(sourceChatId)
      ? selectedIds.filter((id) => id !== sourceChatId)
      : [...selectedIds, sourceChatId];
    if (next.length > MAX_SOURCES) return;
    try {
      await replaceSources.mutateAsync({ chatId, sourceChatIds: next });
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : localizeUi("ui.chat.chatcontextsourcespicker.couldNotUpdateSourceChats"),
      );
    }
  };

  const selectedChats = selectedIds.map((id) => {
    const link = links.find((candidate) => candidate.sourceChatId === id);
    const chat = (chats as Chat[]).find((candidate) => candidate.id === id);
    return { link, chat };
  });

  return (
    <div className="space-y-2">
      <p className="text-[0.6875rem] leading-relaxed text-[var(--muted-foreground)]">
        {localizeUi(
          conversationsOnly
            ? "ui.chat.chatcontextsourcespicker.selectedConversationsProvideRecentDaysAndSummaries"
            : "ui.chat.chatcontextsourcespicker.selectedChatsProvideTheirCompleteVisibleCurrentDayTranscript",
        )}
      </p>
      {selectedIds.length > 0 && (
        <div className="space-y-1 rounded-lg bg-[var(--primary)]/10 p-2 ring-1 ring-[var(--primary)]/30">
          <div className="text-[0.625rem] font-medium uppercase tracking-wider text-[var(--primary)]">
            {localizeUi("ui.chat.chatcontextsourcespicker.selectedSources", {
              value1: selectedIds.length,
              value2: MAX_SOURCES,
            })}
          </div>
          {selectedChats.map(({ link, chat: source }) => (
            <div
              key={link?.sourceChatId}
              className="flex items-center gap-2 rounded-md bg-[var(--background)] px-2 py-1.5 text-xs"
            >
              <MessageSquare size="0.75rem" className="shrink-0 text-[var(--primary)]" />
              <span className="min-w-0 flex-1 truncate">
                {source
                  ? getConnectedChatDisplayName(source)
                  : (link?.sourceName ?? localizeUi("ui.chat.chatcontextsourcespicker.unavailable"))}
              </span>
              <span className="text-[0.625rem] text-[var(--muted-foreground)]">
                {source
                  ? localizeUi(`ui.chat.chatcontextsourcespicker.mode.${source.mode as SourceMode}`)
                  : localizeUi("ui.chat.chatcontextsourcespicker.unavailable")}
              </span>
              <span className="text-[0.625rem] text-[var(--muted-foreground)]">
                {link?.status === "empty"
                  ? localizeUi("ui.chat.chatcontextsourcespicker.emptyToday")
                  : localizeUi("ui.chat.chatcontextsourcespicker.value1Today", {
                      value1: link?.visibleCurrentDayMessageCount ?? 0,
                    })}
              </span>
              <button
                type="button"
                onClick={() => void save(link!.sourceChatId)}
                aria-label={localizeUi("ui.chat.professormariattachmentpreviews.removeValue1", {
                  value1: source?.name ?? link?.sourceName ?? localizeUi("ui.chat.agentsuitemodal.source"),
                })}
                className="text-[var(--muted-foreground)] hover:text-[var(--destructive)]"
              >
                <X size="0.75rem" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="overflow-hidden rounded-lg bg-[var(--card)] ring-1 ring-[var(--border)]">
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2">
          <Search size="0.75rem" className="shrink-0 text-[var(--muted-foreground)]" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={localizeUi("ui.chat.chatcontextsourcespicker.searchSourceChats")}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--muted-foreground)]"
          />
          {!conversationsOnly && (
            <select
              value={filter}
              onChange={(event) => setFilter(event.target.value as SourceFilter)}
              aria-label={localizeUi("ui.chat.chatcontextsourcespicker.filterSourceChats")}
              className="max-w-28 bg-transparent text-[0.6875rem] text-[var(--muted-foreground)] outline-none"
            >
              <option value="all">{localizeUi("ui.chat.chatsettingsdrawer.spriteLayoutAll")}</option>
              <option value="conversation">{localizeUi("settings.modes.conversations")}</option>
              <option value="roleplay">{localizeUi("ui.noodle.noodlehome.roleplays")}</option>
              <option value="game">{localizeUi("ui.noodle.noodlehome.games")}</option>
            </select>
          )}
        </div>
        <div className="max-h-56 overflow-y-auto">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 px-3 py-6 text-xs text-[var(--muted-foreground)]">
              <Loader2 size="0.75rem" className="animate-spin" />
              {localizeUi("ui.chat.chatcontextsourcespicker.loadingSourceChats")}
            </div>
          ) : (
            candidates.map((source) => {
              const selected = selectedSet.has(source.id);
              const characterCount = source.characterIds.length;
              return (
                <button
                  key={source.id}
                  type="button"
                  onClick={() => void save(source.id)}
                  disabled={replaceSources.isPending || (!selected && selectedIds.length >= MAX_SOURCES)}
                  className={cn(
                    "flex w-full items-center gap-2.5 border-b border-[var(--border)]/60 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-[var(--accent)] disabled:opacity-60",
                    selected && "bg-[var(--primary)]/10",
                  )}
                >
                  <MessageSquare size="0.75rem" className="shrink-0 text-[var(--muted-foreground)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs">{getConnectedChatDisplayName(source)}</span>
                    <span className="flex items-center gap-1 text-[0.625rem] text-[var(--muted-foreground)]">
                      <span>{localizeUi(`ui.chat.chatcontextsourcespicker.mode.${source.mode as SourceMode}`)}</span>
                      <span>·</span>
                      <span>
                        {localizeUi("ui.chat.chatcontextsourcespicker.characterCount", { count: characterCount })}
                      </span>
                      {!conversationsOnly && (
                        <>
                          <Clock3 size="0.625rem" />
                          <span>{localizeUi("ui.chat.chatcontextsourcespicker.currentDayResolvedAtGeneration")}</span>
                        </>
                      )}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "flex h-4 w-4 items-center justify-center rounded border",
                      selected
                        ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-foreground)]"
                        : "border-[var(--border)]",
                    )}
                  >
                    {selected && <Check size="0.625rem" />}
                  </span>
                </button>
              );
            })
          )}
          {!isLoading && candidates.length === 0 && (
            <p className="px-3 py-5 text-center text-[0.6875rem] text-[var(--muted-foreground)]">
              {localizeUi("ui.chat.chatcontextsourcespicker.noMatchingSourceChats")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
