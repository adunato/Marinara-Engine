// Read-only source chats for a Roleplay or Scene: today's messages from the chats picked here join its prompt.
import { useTranslation as useUiTranslation } from "react-i18next";
import { MessageCircle } from "lucide-react";
import { ChatContextSourcesPicker } from "../../../components/chat/ChatContextSourcesPicker";
import { ChatSettingsSection } from "../ChatSettingsSection";

export function ContextSourcesSection({ chatId }: { chatId: string }) {
  const { t: localizeUi } = useUiTranslation();
  return (
    <ChatSettingsSection
      id="chat-context-sources"
      label={localizeUi("ui.chat.chatsettingsdrawer.sourceChats")}
      icon={<MessageCircle size="0.875rem" />}
      help={localizeUi("ui.chat.chatsettingsdrawer.chooseReadOnlyChatsWhoseCompleteCurrentDayTranscript")}
    >
      <ChatContextSourcesPicker chatId={chatId} />
    </ChatSettingsSection>
  );
}
