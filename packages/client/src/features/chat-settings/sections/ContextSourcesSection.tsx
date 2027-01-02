// Read-only source chats. A Roleplay or Scene reads today's messages from the chats picked here; a Conversation reads
// their last days in full and their summaries for the days before.
import { useTranslation as useUiTranslation } from "react-i18next";
import { MessageCircle } from "lucide-react";
import { normalizeSourceChatFullDays, SOURCE_CHAT_FULL_DAYS } from "@marinara-engine/shared";
import { ChatContextSourcesPicker } from "../../../components/chat/ChatContextSourcesPicker";
import { DraftNumberInput } from "../../../components/ui/DraftNumberInput";
import { useUpdateChatMetadata } from "../../../hooks/use-chats";
import { ChatSettingsSection } from "../ChatSettingsSection";

interface ContextSourcesSectionProps {
  chatId: string;
  metadata: Record<string, unknown>;
  isConversation: boolean;
}

export function ContextSourcesSection({ chatId, metadata, isConversation }: ContextSourcesSectionProps) {
  const { t: localizeUi } = useUiTranslation();
  const updateMeta = useUpdateChatMetadata();
  return (
    <ChatSettingsSection
      id="chat-context-sources"
      label={localizeUi("ui.chat.chatsettingsdrawer.sourceChats")}
      icon={<MessageCircle size="0.875rem" />}
      help={localizeUi(
        isConversation
          ? "ui.chat.chatsettingsdrawer.conversationSourceChatsHelp"
          : "ui.chat.chatsettingsdrawer.chooseReadOnlyChatsWhoseCompleteCurrentDayTranscript",
      )}
    >
      <div className="space-y-2.5">
        <ChatContextSourcesPicker chatId={chatId} conversationsOnly={isConversation} />
        {isConversation && (
          <div className="space-y-1.5">
            <span className="text-xs font-medium">{localizeUi("ui.chat.chatsettingsdrawer.sourceChatFullDays")}</span>
            <DraftNumberInput
              value={normalizeSourceChatFullDays(metadata.sourceChatFullDays)}
              min={SOURCE_CHAT_FULL_DAYS.MIN}
              max={SOURCE_CHAT_FULL_DAYS.MAX}
              onCommit={(sourceChatFullDays) => updateMeta.mutate({ id: chatId, sourceChatFullDays })}
              ariaLabel={localizeUi("ui.chat.chatsettingsdrawer.sourceChatFullDays")}
              className="mari-chrome-field w-full !rounded-md px-3 py-2 text-xs"
            />
            <p className="text-[0.625rem] text-[var(--muted-foreground)]">
              {localizeUi("ui.chat.chatsettingsdrawer.sourceChatFullDaysDescription")}
            </p>
          </div>
        )}
      </div>
    </ChatSettingsSection>
  );
}
