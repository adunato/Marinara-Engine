import assert from "node:assert/strict";

import {
  CharacterBriefingTemplateError,
  parseCharacterBriefingTemplate,
  reconstructCharacterBriefing,
} from "../../packages/shared/src/utils/character-briefing.js";

const finalReferenceCases = [
  {
    type: "lorebook",
    source: String.raw`[[Consider Jace's personality. $[lorebook:md1PVBtepwdFsuejhZnPJ|Voss Family Dynamics]]]`,
    label: "Voss Family Dynamics",
    id: "md1PVBtepwdFsuejhZnPJ",
  },
  {
    type: "character",
    source: String.raw`[[Consider $[character:character-1|Jace]]]`,
    label: "Jace",
    id: "character-1",
  },
  {
    type: "persona",
    source: String.raw`[[Consider $[persona:persona-1|Daniele]]]`,
    label: "Daniele",
    id: "persona-1",
  },
] as const;

for (const testCase of finalReferenceCases) {
  const [slot] = parseCharacterBriefingTemplate(testCase.source);
  assert.ok(slot, `${testCase.type} final reference should parse`);
  assert.equal(slot.instruction, testCase.source.slice(2, -2));
  assert.deepEqual(slot.references, [
    {
      type: testCase.type,
      id: testCase.id,
      label: testCase.label,
      startOffset: testCase.source.indexOf("$["),
      endOffsetExclusive: testCase.source.lastIndexOf("]]"),
    },
  ]);
  assert.equal(slot.endOffsetExclusive, testCase.source.length);
  assert.equal(reconstructCharacterBriefing(testCase.source, [slot], ["generated"]), "generated");
}

const ordinary = parseCharacterBriefingTemplate("Before [[ordinary instruction]] after");
assert.equal(ordinary.length, 1);
assert.equal(ordinary[0]?.instruction, "ordinary instruction");

const escapedLabel = String.raw`[[Use $[character:character-2|A\]B]]]`;
const [escapedSlot] = parseCharacterBriefingTemplate(escapedLabel);
assert.equal(escapedSlot?.references[0]?.label, "A]B");
assert.equal(escapedSlot?.references[0]?.endOffsetExclusive, escapedLabel.lastIndexOf("]]"));

for (const malformed of [
  String.raw`[[Use $[lorebook:book-1|Missing]]`,
  String.raw`[[Use $[persona:persona 1|Invalid ID]]]`,
]) {
  assert.throws(
    () => parseCharacterBriefingTemplate(malformed),
    (error: unknown) =>
      error instanceof CharacterBriefingTemplateError &&
      /Malformed entity reference|Unclosed Character Briefing instruction/u.test(error.message),
  );
}

console.info("Character Briefing parser regressions passed.");
