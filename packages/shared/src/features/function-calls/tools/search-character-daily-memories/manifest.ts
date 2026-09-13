import type { ToolDefinition } from "../../tool-definitions.js";

export const searchCharacterDailyMemoriesToolManifest = {
  name: "search_character_daily_memories",
  description:
    "Search the current character's Daily Memories for evidence relevant to a query. Results are grouped by day from newest to oldest and include each memory's saved importance (1-5).",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Semantic description of the memories or evidence to retrieve." },
    },
    required: ["query"],
    additionalProperties: false,
  },
} satisfies ToolDefinition;
