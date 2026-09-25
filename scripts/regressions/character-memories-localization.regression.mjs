import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const componentPath = path.join(
  repositoryRoot,
  "packages/client/src/components/characters/CharacterMemoriesTab.tsx",
);
const localePath = path.join(repositoryRoot, "packages/client/src/localization/locales/en.json");
const component = readFileSync(componentPath, "utf8");
const english = JSON.parse(readFileSync(localePath, "utf8"));

const literalKeys = [...component.matchAll(/\bt\("([^"]+)"/g)].map((match) => match[1]);
const dynamicLabelCall = /t\(`ui\.characters\.charactermemoriestab\.\$\{key\}`\)/;
assert.match(component, dynamicLabelCall, "Expected the settings labels to use the Character Memories namespace");

const settingLabels = component.match(/\{\(\[([^\]]+)\]\s+as const\)\.map\(\(key\)\s*=>/);
assert.ok(settingLabels, "Expected an explicit list of dynamic settings label keys");
const dynamicKeys = [...settingLabels[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
assert.ok(dynamicKeys.length > 0, "Expected at least one dynamic settings label key");

const keys = [...new Set([...literalKeys, ...dynamicKeys.map((key) => `ui.characters.charactermemoriestab.${key}`)])];
assert.ok(keys.length > 0, "Expected Character Memories translation lookups");

for (const key of keys) {
  assert.ok(Object.hasOwn(english, key), `Missing canonical English translation for ${key}`);
  assert.notEqual(english[key], key, `Canonical English translation still exposes its key: ${key}`);
  assert.ok(!english[key].includes("ui.characters."), `Canonical English translation exposes a raw key: ${key}`);
}

assert.doesNotMatch(
  component,
  />\s*ui\.characters\.[\w.-]+\s*</,
  "Character Memories must not render a raw ui.characters key as JSX text",
);

console.log(`Character Memories localization regression passed (${keys.length} translation keys).`);
