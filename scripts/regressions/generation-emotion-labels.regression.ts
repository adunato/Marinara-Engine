import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  buildCharacterEmotionStateMap,
  buildGenerationCharacterEmotionSnapshots,
  resolveGenerationEmotionSnapshot,
  validateCharacterEmotionEntries,
} from "../../packages/server/src/services/generation/character-emotion-runtime.js";
import {
  resolveMessageGenerationEmotion,
  resolveMessageGenerationEmotionLabel,
} from "../../packages/client/src/lib/message-emotions.js";

const profile = {
  enabled: true,
  defaultStateId: "calm",
  states: [
    { id: "calm", label: "Calm / Open", description: "Settled and receptive." },
    { id: "wary", label: "Wary / Guarded", description: "Cautious and protective." },
  ],
};

assert.deepEqual(resolveGenerationEmotionSnapshot(profile, "wary"), {
  stateId: "wary",
  label: "Wary / Guarded",
});
assert.deepEqual(resolveGenerationEmotionSnapshot(profile, undefined), {
  stateId: "calm",
  label: "Calm / Open",
});
assert.deepEqual(resolveGenerationEmotionSnapshot(profile, "removed-state"), {
  stateId: "calm",
  label: "Calm / Open",
});
assert.equal(resolveGenerationEmotionSnapshot({ ...profile, enabled: false }, "wary"), null);
assert.equal(resolveGenerationEmotionSnapshot(undefined, "wary"), null);

const snapshots = buildGenerationCharacterEmotionSnapshots(
  [
    { id: "character-a", emotionProfile: profile },
    { id: "character-b", emotionProfile: { ...profile, defaultStateId: "wary" } },
  ],
  { "character-a": "wary" },
);
assert.deepEqual(snapshots, {
  "character-a": { stateId: "wary", label: "Wary / Guarded" },
  "character-b": { stateId: "wary", label: "Wary / Guarded" },
});

const message = {
  extra: {
    generationCharacterEmotions: {
      "character-a": { stateId: "wary", label: "Wary / Guarded" },
    },
    characterEmotions: {
      "character-a": "calm",
    },
  },
};
assert.deepEqual(resolveMessageGenerationEmotion(message, "character-a"), {
  stateId: "wary",
  label: "Wary / Guarded",
});
assert.equal(resolveMessageGenerationEmotionLabel(message, "character-a"), "Wary / Guarded");
assert.equal(
  resolveMessageGenerationEmotionLabel(message, "character-a", profile),
  "Calm / Open",
  "final Expression Engine state takes precedence when its profile state is configured",
);
assert.equal(message.extra.characterEmotions["character-a"], "calm", "post-generation state remains independent");

const availableEmotionCharacter = {
  characterId: "character-a",
  characterName: "Emma",
  previousStateId: "calm",
  defaultStateId: "calm",
  states: [...profile.states, { id: "lovestruck", label: "Lovestruck", description: "Openly enamored." }],
};
const emotionOnlyResult = validateCharacterEmotionEntries(
  [{ characterId: "character-a", emotionStateId: "lovestruck" }],
  [availableEmotionCharacter],
).emotions;
assert.deepEqual(
  buildCharacterEmotionStateMap(emotionOnlyResult),
  { "character-a": "lovestruck" },
  "an emotion-only sprite_change entry must persist its final state",
);
assert.deepEqual(
  buildCharacterEmotionStateMap([
    { characterId: "character-a", emotionStateId: "lovestruck" },
    { characterId: "character-b", emotionStateId: "wary" },
    { characterId: "character-a", emotionStateId: "calm" },
    { characterId: "character-c", emotionStateId: "   " },
  ]),
  { "character-a": "lovestruck", "character-b": "wary" },
  "multiple final character states must remain distinct without duplicate overwrites",
);

const generateRouteSource = readFileSync(
  new URL("../../packages/server/src/routes/generate.routes.ts", import.meta.url),
  "utf8",
);
assert.match(
  generateRouteSource,
  /const emotionValidation = validateCharacterEmotionEntries\(spriteData\.expressions, availableEmotions\)/u,
  "sprite persistence must validate emotion entries independently of sprite expressions",
);
assert.match(
  generateRouteSource,
  /buildCharacterEmotionStateMap\(spriteData\.expressions\)/u,
  "sprite persistence must write validated final emotion states to message extra",
);

assert.equal(resolveMessageGenerationEmotionLabel({ extra: {} }, "character-a"), null);
assert.equal(resolveMessageGenerationEmotionLabel({ extra: "{}" }, "character-a"), null);
assert.equal(
  resolveMessageGenerationEmotionLabel(
    { extra: { generationCharacterEmotions: { "character-a": { stateId: "wary", label: "   " } } } },
    "character-a",
  ),
  null,
);
assert.equal(
  resolveMessageGenerationEmotionLabel(
    {
      extra: {
        generationCharacterEmotions: { "character-a": { stateId: "wary", label: "Wary / Guarded" } },
        characterEmotions: { "character-a": "removed-state" },
      },
    },
    "character-a",
    profile,
  ),
  "Wary / Guarded",
  "unknown final state IDs fall back to the persisted generation snapshot",
);
assert.equal(
  resolveMessageGenerationEmotionLabel(
    { extra: { generationCharacterEmotions: { "character-a": { stateId: 7, label: "Wary" } } } },
    "character-a",
  ),
  null,
);

const renamedLiveProfile = {
  ...profile,
  states: profile.states.map((state) => (state.id === "wary" ? { ...state, label: "Renamed live label" } : state)),
};
assert.equal(resolveGenerationEmotionSnapshot(renamedLiveProfile, "wary")?.label, "Renamed live label");
assert.equal(
  resolveMessageGenerationEmotionLabel(message, "character-a"),
  "Wary / Guarded",
  "persisted message label must not follow later card renames",
);

console.info("Generation emotion label regression passed.");
