import { replaceBuiltInAgentDefinitions, type BuiltInAgentManifest } from "@marinara-engine/shared";
import { capabilityPackageManager } from "./package-manager.service.js";

export async function initializeCapabilityAgentRegistry(): Promise<void> {
  await refreshCapabilityAgentRegistry();
}

export async function refreshCapabilityAgentRegistry(): Promise<readonly BuiltInAgentManifest[]> {
  const packageDefinitions = await capabilityPackageManager.agentDefinitions();
  // CR045 extends Expression Engine to Conversation. Older downloadable
  // packages can still carry the historical Roleplay-only allowlist, so
  // normalize that metadata at the host boundary until those packages update.
  const definitions = packageDefinitions.map((definition) => {
    if (definition.id !== "expression" || definition.modeAllowlist?.includes("conversation")) return definition;
    return {
      ...definition,
      modeAllowlist: [...(definition.modeAllowlist ?? []), "conversation" as const],
    };
  });
  replaceBuiltInAgentDefinitions(definitions);
  return definitions;
}
