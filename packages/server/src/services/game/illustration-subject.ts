// ──────────────────────────────────────────────
// Game: who a scene illustration is about (CR085)
//
// A Game illustration shows one character drawn from their own reference picture, or no people.
// The model picks who the moment is about without being told who has a picture. Everything else
// here is decided by code, so the picture never falls back to a less important character.
// ──────────────────────────────────────────────
import { nameLookupWithoutLeadingPrefix, normalizeAvatarLookupName } from "./npc-avatar-utils.js";

/** How the model decides who the moment is about. Shared by scene analysis and the separate choice request. */
export const ILLUSTRATION_MAIN_CHARACTER_RULES = [
  "Choose the one character the moment is about, in this order:",
  "(a) the character who does or goes through the important thing: confesses, strikes the final blow, is revealed, dies;",
  "(b) if two matter equally, the one whose action or reaction carries the scene (in a confession, the person confessing);",
  "(c) if still tied, the one the narration spends the most time on;",
  "(d) if the moment is not about a person, nobody (null).",
  "Being present, speaking, or being named first is not enough.",
  "Never choose the player's own character. If the moment is mainly about them, choose the person they are facing if that person is central to it, otherwise null.",
].join(" ");

/** What the finished picture may show. Added in code, so a customised prompt template cannot drop it. */
export function illustrationSubjectRule(mainCharacter: string | null): string {
  return mainCharacter
    ? `Final subject rule: ${mainCharacter} is the only figure in this image, shown alone and matching their attached reference picture. Nobody else is visible, not even in the background or as the viewer's hands or arms.`
    : "Final subject rule: this image contains no people or characters. Show only the place, objects, and aftermath, without the viewer's hands or arms.";
}

export function illustrationSubjectNegativePrompt(mainCharacter: string | null): string {
  return mainCharacter
    ? "multiple people, second person, crowd, bystanders"
    : "people, person, human, character, crowd, face, silhouette, hands";
}

/** A safe description for when the writer fails: it never repeats a request that may describe several people. */
export function buildPlainIllustrationPrompt(args: {
  mainCharacter: string | null;
  location?: string | null;
  weather?: string | null;
  time?: string | null;
}): string {
  const clean = (value: string | null | undefined) => value?.replace(/\s+/g, " ").trim().slice(0, 300) ?? "";
  const place = clean(args.location) || "the current scene location";
  return [
    args.mainCharacter
      ? `A cinematic scene showing ${args.mainCharacter} alone at ${place}, with cinematic lighting and a detailed setting.`
      : `A cinematic, atmospheric view of ${place}, empty of people, with a detailed setting.`,
    clean(args.weather) ? `Weather: ${clean(args.weather)}.` : "",
    clean(args.time) ? `Time: ${clean(args.time)}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function plainIllustrationTitle(mainCharacter: string | null, location?: string | null): string {
  return mainCharacter ?? (location?.replace(/\s+/g, " ").trim().slice(0, 160) || "The scene");
}

export interface IllustrationCastMember {
  /** Identifies the member to the caller, for example a card id. */
  key: string;
  name: string;
}

const PLAYER_WORDS = new Set(["player", "the player", "you", "protagonist", "the protagonist", "user", "persona"]);

export type IllustrationNameMatch =
  | { kind: "nobody" }
  | { kind: "persona" }
  | { kind: "cast"; member: IllustrationCastMember }
  | { kind: "unknown"; name: string };

/** Match the chosen name to the game's cast. An exact cast name wins over a partial match with the persona. */
export function matchIllustrationCharacter(
  name: string | null | undefined,
  cast: readonly IllustrationCastMember[],
  personaName: string | null | undefined,
): IllustrationNameMatch {
  const chosen = name?.trim();
  const normalized = chosen ? normalizeAvatarLookupName(chosen) : "";
  if (!chosen || !normalized) return { kind: "nobody" };

  const persona = personaName?.trim() ?? "";
  if (persona && normalizeAvatarLookupName(persona) === normalized) return { kind: "persona" };
  const exact = cast.filter((member) => normalizeAvatarLookupName(member.name) === normalized);
  if (exact[0]) return { kind: "cast", member: exact[0] };
  if (PLAYER_WORDS.has(normalized)) return { kind: "persona" };

  // A shorter form of a name counts ("Lyra" or "Captain Lyra" for Lyra Vane). One shared word does not: Marcus Vane
  // is somebody else, and must not get Lyra's face. A short form that fits two people matches neither of them.
  const chosenWords = nameLookupWithoutLeadingPrefix(normalized).split(" ");
  const isShortFormOf = (fullName: string) => {
    const words = new Set(normalizeAvatarLookupName(fullName).split(" "));
    return chosenWords.every((word) => words.has(word));
  };
  const members = cast.filter((member) => isShortFormOf(member.name));
  const fitsPersona = !!persona && isShortFormOf(persona);
  if (fitsPersona && !members.length) return { kind: "persona" };
  return members.length === 1 && !fitsPersona
    ? { kind: "cast", member: members[0]! }
    : { kind: "unknown", name: chosen };
}

export function buildIllustrationSubjectChoiceMessages(args: {
  narration: string;
  /** What the picture was asked to show. A turn can hold several moments, and this says which one is meant. */
  requestedMoment: string;
  castNames: readonly string[];
  personaName: string | null;
}): Array<{ role: "system" | "user"; content: string }> {
  return [
    {
      role: "system",
      content: [
        "You choose the subject of one illustration for a role-playing game turn.",
        ILLUSTRATION_MAIN_CHARACTER_RULES,
        'Return strict JSON only: {"mainCharacter": "<name>" or null, "reason": "<one short sentence>"}.',
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        args.personaName ? `The player's own character, never to be chosen: ${args.personaName}` : "",
        args.castNames.length ? `Known character names, for spelling: ${args.castNames.join(", ")}` : "",
        `<requested_picture>\n${args.requestedMoment}\n</requested_picture>`,
        `<completed_turn_narration>\n${args.narration}\n</completed_turn_narration>`,
        "Choose for the moment in the requested picture. Create JSON now.",
      ]
        .filter(Boolean)
        .join("\n\n"),
    },
  ];
}

/** Null when the reply is unusable, which the caller treats as nobody. */
export function parseIllustrationSubjectChoice(
  raw: unknown,
): { mainCharacter: string | null; reason: string | null } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.mainCharacter !== null && typeof record.mainCharacter !== "string") return null;
  const name = (record.mainCharacter ?? "").trim().slice(0, 200);
  return {
    mainCharacter: !name || /^(?:null|none|nobody|no one)$/iu.test(name) ? null : name,
    reason: typeof record.reason === "string" ? record.reason.trim().slice(0, 300) || null : null,
  };
}

/** The character's picture comes first, so a service that accepts one reference still receives it. */
export function orderIllustrationReferences(
  characterReference: string | null,
  locationReference: string | null,
  limit: number,
): { referenceImages: string[]; locationAttached: boolean } {
  const referenceImages = [characterReference, locationReference]
    .filter((image): image is string => !!image)
    .slice(0, Math.max(0, limit));
  return {
    referenceImages,
    locationAttached: !!locationReference && referenceImages.length > (characterReference ? 1 : 0),
  };
}
