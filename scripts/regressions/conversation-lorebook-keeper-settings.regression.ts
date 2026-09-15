import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(
  new URL("../../packages/client/src/components/chat/ChatSettingsDrawer.tsx", import.meta.url),
  "utf8",
);
const conversationSectionStart = source.indexOf('id="conversation-agents"');
const conversationSectionEnd = source.indexOf('id="conversation-connected-chats"');

assert.notEqual(conversationSectionStart, -1, "Conversation settings must render an agent section");
assert.notEqual(conversationSectionEnd, -1, "Conversation settings must retain its connected-chats boundary");
assert.ok(
  conversationSectionStart < conversationSectionEnd,
  "Conversation agent settings must appear before connected-chat settings",
);

const conversationSection = source.slice(conversationSectionStart, conversationSectionEnd);
assert.match(
  conversationSection,
  /availableAgents\.some\(\(agent\) => agent\.id === "lorebook-keeper"\)/u,
  "Conversation settings must expose the installed Lorebook Keeper",
);
assert.match(
  conversationSection,
  /setLorebookKeeperEnabled\(enabled\)/u,
  "Conversation Lorebook Keeper control must use the persisted enable callback",
);

const callbackStart = source.indexOf("const setLorebookKeeperEnabled");
const callbackEnd = source.indexOf("const updateExpressionSetup", callbackStart);
assert.notEqual(callbackStart, -1, "Lorebook Keeper Conversation enable callback must exist");
assert.notEqual(callbackEnd, -1, "Lorebook Keeper Conversation enable callback must be bounded");
const callback = source.slice(callbackStart, callbackEnd);
assert.match(callback, /enableAgents: true/u, "Enabling the Keeper must enable the chat agent pipeline");
assert.match(callback, /activeAgentIds: enabled/u, "The Keeper toggle must persist active agent IDs");

console.log("Conversation Lorebook Keeper settings regressions passed.");
