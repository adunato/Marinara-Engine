/** Shared contracts for character-owned generated briefings. */
export type CharacterBriefingState = {
  characterId: string;
  sourceTemplate: string;
  generationConnectionId: string | null;
  latestBriefing: string | null;
  injectionEnabled: boolean;
  latestGeneratedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};
export type CharacterBriefingPatch = {
  sourceTemplate?: string;
  generationConnectionId?: string | null;
  latestBriefing?: string;
  injectionEnabled?: boolean;
};
export type CharacterBriefingEntityType = "character" | "persona" | "lorebook";
export type CharacterBriefingEntityReference = {
  type: CharacterBriefingEntityType;
  id: string;
  label: string;
  startOffset: number;
  endOffsetExclusive: number;
};
export type CharacterBriefingInstructionSlot = {
  slotIndex: number;
  startOffset: number;
  endOffsetExclusive: number;
  raw: string;
  instruction: string;
  references: CharacterBriefingEntityReference[];
};

/** The active, incomplete `$` query at an editor caret. Offsets are source offsets. */
export type CharacterBriefingActiveReferenceQuery = {
  query: string;
  startOffset: number;
  endOffsetExclusive: number;
};
