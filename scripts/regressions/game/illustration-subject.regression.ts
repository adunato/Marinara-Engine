// CR085: a Game illustration shows the main character of the moment, drawn from their own reference picture, or no
// people. Runs the real preview and generation routes against a fixture text model and image service.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtureDir = mkdtempSync(join(tmpdir(), "marinara-illustration-subject-"));
process.env.DATA_DIR = fixtureDir;
process.env.FILE_STORAGE_DIR = join(fixtureDir, "storage");
process.env.MARINARA_ENV_FILE = join(fixtureDir, ".env");
writeFileSync(process.env.MARINARA_ENV_FILE, "");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.IMAGE_LOCAL_URLS_ENABLED = "true";
process.env.PROVIDER_LOCAL_URLS_ENABLED = "true";
process.env.LOG_LEVEL = "silent";

const requireServer = createRequire(new URL("../../../packages/server/package.json", import.meta.url));
const Fastify = requireServer("fastify") as typeof import("fastify").default;
const { getDB, closeDB } = await import("../../../packages/server/src/db/connection.js");
const { gameRoutes } = await import("../../../packages/server/src/routes/game.routes.js");
const { characterDataSchema } = await import("../../../packages/shared/dist/index.js");
const { createChatsStorage } = await import("../../../packages/server/src/services/storage/chats.storage.js");
const { createCharactersStorage } = await import("../../../packages/server/src/services/storage/characters.storage.js");
const { createConnectionsStorage } =
  await import("../../../packages/server/src/services/storage/connections.storage.js");
const { createPromptOverridesStorage } =
  await import("../../../packages/server/src/services/storage/prompt-overrides.storage.js");
const {
  buildPlainIllustrationPrompt,
  matchIllustrationCharacter,
  orderIllustrationReferences,
  parseIllustrationSubjectChoice,
} = await import("../../../packages/server/src/services/game/illustration-subject.js");
const { buildSceneIllustrationProviderPrompt } =
  await import("../../../packages/server/src/services/game/game-asset-generation.js");
const { imageConnectionReferencePictureLimit } =
  await import("../../../packages/server/src/services/image/image-generation.js");
const { buildSceneAnalyzerUserPrompt } =
  await import("../../../packages/server/src/services/sidecar/scene-analyzer.js");
const { postProcessSceneResult } = await import("../../../packages/server/src/services/sidecar/scene-postprocess.js");

// ── Matching the chosen name ──
const cast = [
  { key: "lyra", name: "Lyra Vane" },
  { key: "npc", name: "Elena Voss" },
  { key: "npc", name: "Elena Marsh" },
];
const kindOf = (name: string | null) => matchIllustrationCharacter(name, cast, "Sam Reed").kind;
assert.equal(kindOf("Lyra"), "cast", "a first name finds the cast member");
assert.equal(kindOf("Captain Lyra"), "cast", "a title does not hide a cast member");
assert.equal(kindOf("Elena"), "unknown", "a name two people share matches neither");
for (const stranger of ["Marcus Vane", "Lyra Vane's father", "sister of Lyra", "Elena Reed", "Marcus Reed"]) {
  assert.equal(kindOf(stranger), "unknown", `${stranger} only shares a word with somebody else`);
}
assert.equal(kindOf("Sam"), "persona");
assert.equal(kindOf("the player"), "persona");
assert.equal(kindOf(null), "nobody");
assert.equal(matchIllustrationCharacter("Sam", [{ key: "sam", name: "Sam" }], "Sam Reed").kind, "cast");

assert.deepEqual(parseIllustrationSubjectChoice({ mainCharacter: "none" }), { mainCharacter: null, reason: null });
assert.equal(parseIllustrationSubjectChoice({ reason: "no name given" }), null);

for (const mainCharacter of ["凛", null]) {
  const plain = buildPlainIllustrationPrompt({ mainCharacter, location: "森" });
  assert.ok(plain.length >= 40, "the shortest plain description passes the request schema after prompt review");
}

// ── The character's picture wins over the map picture ──
assert.deepEqual(orderIllustrationReferences("face", "map", 1), { referenceImages: ["face"], locationAttached: false });
assert.deepEqual(orderIllustrationReferences("face", "map", 4), {
  referenceImages: ["face", "map"],
  locationAttached: true,
});
assert.deepEqual(orderIllustrationReferences(null, "map", 1), { referenceImages: ["map"], locationAttached: true });

// ── How many pictures the image service passes on ──
const comfy = (comfyWorkflow: string) =>
  imageConnectionReferencePictureLimit({
    source: "comfyui",
    baseUrl: "http://127.0.0.1:1",
    apiKey: "",
    serviceHint: "comfyui",
    comfyWorkflow,
  });
assert.equal(await comfy('{"a":"%prompt%"}'), 0);
assert.equal(await comfy('{"a":"%reference_image%"}'), 1);
assert.equal(await comfy('{"a":"%reference_image_01%","b":"%reference_image_name_02%"}'), 2);

// ── Scene analysis asks for one name and passes one on ──
const analyzerContext = {
  currentState: "exploration" as const,
  availableBackgrounds: [],
  availableSfx: [],
  activeWidgets: [],
  trackedNpcs: [],
  characterNames: ["Sam Reed", "Lyra Vane"],
  personaName: "Sam Reed",
  currentBackground: null,
  currentMusic: null,
  currentAmbient: null,
  currentWeather: null,
  currentTimeOfDay: null,
  canGenerateIllustrations: true,
};
const analyzerPrompt = buildSceneAnalyzerUserPrompt("Lyra lowers her sword.", undefined, analyzerContext);
assert.match(analyzerPrompt, /"mainCharacter":"<name>" OR null/u);
assert.match(analyzerPrompt, /The player's own character is Sam Reed/u);
const analyzed = (illustration: Record<string, unknown>) =>
  postProcessSceneResult(
    { illustration: { prompt: "p".repeat(60), ...illustration } } as never,
    {
      availableBackgrounds: [],
      availableSfx: [],
      validWidgetIds: new Set(),
      characterNames: [],
    } as never,
  ).illustration?.characters;
assert.deepEqual(analyzed({ mainCharacter: "Lyra", characters: ["Lyra", "Korr"] }), ["Lyra"]);
assert.equal(analyzed({ mainCharacter: null, characters: ["Korr"] }), undefined);

// ── Rewriting cannot drop the rule, and Storyboard frames do not get it ──
const promptRequest = {
  chatId: "rule",
  prompt: "A rain-dark courtyard with a broken gate.",
  imgModel: "unused",
  imgBaseUrl: "",
  imgApiKey: "",
};
const rewritten = await buildSceneIllustrationProviderPrompt({
  ...promptRequest,
  mainCharacter: "Lyra Vane",
  dynamicPromptGenerator: async () => "Rewritten: a courtyard in the rain at dusk.",
});
assert.match(rewritten.prompt, /^Rewritten:[\s\S]*Final subject rule: Lyra Vane is the only figure/u);
const frame = await buildSceneIllustrationProviderPrompt({ ...promptRequest, characters: ["Lyra", "Korr"] });
assert.match(frame.prompt, /Characters: Lyra, Korr\./u);
assert.doesNotMatch(frame.prompt, /Final subject rule/u);

// ── The routes ──
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const face = (name: string) => Buffer.concat([Buffer.from(png, "base64"), Buffer.from(name)]);
type TextRequest = { system: string; user: string };
const textRequests: TextRequest[] = [];
const imageRequests: Array<{ url: string; prompt: string; reference: string | null }> = [];
let chosen: unknown = null;
let failDescription = false;
let descriptionReply: string | null = null;
const provider = createServer(async (request, response) => {
  if (request.method === "GET") {
    const models = [
      { id: "no-pictures", supported_parameters: { max_input_images: 0 } },
      { id: "one-picture", supported_parameters: { max_input_images: 1 } },
    ];
    const schema = request.url?.endsWith("with-picture") ? { properties: { image_url: {} } } : { properties: {} };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: request.url?.includes("image-models") ? models : { inputSchema: schema } }));
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const reply = (status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (request.url === "/v1/chat/completions") {
    const text = (role: string) =>
      body.messages
        .filter((message: { role: string }) => message.role === role)
        .map((message: { content: string }) => message.content)
        .join("\n");
    const sent = { system: text("system"), user: text("user") };
    textRequests.push(sent);
    const isChoice = sent.system.includes("You choose the subject");
    if (!isChoice && failDescription) return reply(400, { error: { message: "fixture failure" } });
    const content = isChoice
      ? JSON.stringify({ mainCharacter: chosen, reason: "fixture" })
      : (descriptionReply ??
        JSON.stringify({ title: "Described", prompt: "DESCRIBED courtyard in heavy rain under a broken gate." }));
    return reply(200, { choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
  }
  const reference = body.init_images?.[0] ?? body.imageDataUrl ?? body.imageDataUrls?.[0] ?? null;
  imageRequests.push({
    url: request.url!,
    prompt: body.prompt,
    reference: reference ? Buffer.from(reference.replace(/^data:[^,]+,/u, ""), "base64").toString("latin1") : null,
  });
  return reply(200, request.url!.startsWith("/sdapi/") ? { images: [png] } : { data: [{ b64_json: png }] });
});

const db = await getDB();
const app = Fastify();
app.decorate("db", db);
await app.register(gameRoutes, { prefix: "/api/game" });

try {
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const connections = createConnectionsStorage(db);
  const textConnection = await connections.create({
    name: "Text fixture",
    provider: "custom",
    baseUrl: `${origin}/v1`,
    model: "fixture",
    apiKey: "fixture",
  } as never);
  const imageConnection = (name: string, service: string, baseUrl: string, model: string) =>
    connections.create({
      name,
      provider: "image_generation",
      baseUrl,
      model,
      imageService: service,
      imageGenerationSource: service,
      apiKey: "fixture",
    });
  const takesPictures = await imageConnection("Pictures", "automatic1111", origin, "fixture-model");
  const textOnly = await imageConnection("Text only", "openai", `${origin}/v1`, "dall-e-3");
  assert.ok(textConnection && takesPictures && textOnly);

  mkdirSync(join(fixtureDir, "avatars"), { recursive: true });
  const characters = createCharactersStorage(db);
  const card = async (name: string, withPicture: boolean) => {
    const file = `${name.toLowerCase().replaceAll(" ", "-")}.png`;
    if (withPicture) writeFileSync(join(fixtureDir, "avatars", file), face(name));
    const row = await characters.create(
      characterDataSchema.parse({ name, extensions: { appearance: `${name} look` } }),
      withPicture ? `/api/avatars/file/${file}` : undefined,
    );
    assert.ok(row);
    return row.id;
  };
  const lyra = await card("Lyra Vane", true);
  const korr = await card("Korr", false);
  // Not in this game, and only a partial match for the tracked "Elena Voss".
  await card("Elena Marsh", true);
  await card("Old Tomas", true);
  await card("Marcus", true);
  writeFileSync(join(fixtureDir, "avatars", "sam.png"), face("Sam Reed"));
  const persona = await characters.createPersona("Sam Reed", "Persona", "/api/avatars/file/sam.png", {
    appearance: "PERSONA look",
  });
  assert.ok(persona);
  writeFileSync(join(fixtureDir, "avatars", "mira.png"), face("Mira"));

  const chats = createChatsStorage(db);
  const chat = await chats.create({
    name: "Illustration subject",
    mode: "game",
    characterIds: [lyra, korr],
    personaId: persona.id,
    connectionId: textConnection.id,
  });
  assert.ok(chat);
  const npc = (name: string, avatarUrl?: string) => ({
    id: `npc-${name}`,
    name,
    emoji: "",
    description: `${name} notes`,
    location: "",
    reputation: 0,
    notes: [],
    ...(avatarUrl ? { avatarUrl } : {}),
  });
  await chats.patchMetadata(chat.id, {
    enableSpriteGeneration: true,
    gameImageConnectionId: takesPictures.id,
    gamePartyCharacterIds: [lyra, korr],
    gameNpcs: [npc("Mira", "/api/avatars/file/mira.png"), npc("Elena Voss"), npc("Old Tomas")],
  });

  const GROUP_PROMPT = "ORIGINAL group shot: Lyra and Korr clash while guards surround them in the courtyard.";
  const send = async (
    illustration: Record<string, unknown>,
    extra: Record<string, unknown> = {},
    url = "/api/game/generate-assets",
  ) => {
    textRequests.length = 0;
    imageRequests.length = 0;
    const response = await app.inject({
      method: "POST",
      url,
      payload: {
        chatId: chat.id,
        illustration: { prompt: GROUP_PROMPT, reason: "Lyra defeats Korr", slug: "duel", ...illustration },
        illustrationNarration: "Lyra disarms Korr. Korr falls to one knee while the guards watch.",
        forceIllustration: true,
        queueImageGenerationRequests: false,
        imageSizes: { background: { width: 64, height: 64 } },
        ...extra,
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const choiceRequests = () => textRequests.filter((request) => request.system.includes("You choose the subject"));
  const assertShows = (name: string, label: string) => {
    assert.equal(imageRequests.length, 1, label);
    const sent = imageRequests[0]!;
    assert.ok(sent.reference?.endsWith(name), `${label}: their own picture is attached`);
    assert.ok(sent.prompt.includes(`Final subject rule: ${name} is the only figure`), `${label}: ${sent.prompt}`);
    assert.doesNotMatch(sent.prompt, /ORIGINAL|Korr|PERSONA/u, label);
  };
  const assertScenery = (label: string) => {
    assert.equal(imageRequests.length, 1, label);
    const sent = imageRequests[0]!;
    assert.equal(sent.reference, null, `${label}: no picture of anybody`);
    assert.match(sent.prompt, /Final subject rule: this image contains no people/u, label);
    assert.doesNotMatch(sent.prompt, /ORIGINAL|Lyra|Korr|PERSONA| look/u, label);
  };

  await send({ characters: ["Lyra"] });
  assertShows("Lyra Vane", "main character with a picture");
  assert.equal(choiceRequests().length, 0, "scene analysis already chose");
  assert.match(imageRequests[0]!.prompt, /DESCRIBED courtyard/u);
  assert.match(imageRequests[0]!.prompt, /Lyra Vane look/u);
  assert.match(textRequests[0]!.user, /Lyra Vane alone/u);

  await send({ characters: ["Mira"] });
  assertShows("Mira", "a tracked character's portrait counts");
  await send({ characters: ["Old Tomas"] });
  assertShows("Old Tomas", "a tracked character may use the library card with exactly their name");

  await send({ characters: ["Korr"] });
  assertScenery("main character without a picture, although Lyra has one");
  await send({ characters: ["Elena Voss"] });
  assertScenery("a similarly named library card is not used");
  await send({ characters: ["Marcus"] });
  assertScenery("an unrelated library card with the same name as somebody the game does not track");
  await send({ characters: ["Marcus Vane"] });
  assertScenery("a relative who shares a surname does not get Lyra's face");
  await send({ characters: ["Sam"] });
  assertScenery("the persona is never shown, although they have a picture");
  await send({});
  assertScenery("nobody chosen");
  await send({ characters: ["Lyra"] }, { useAvatarReferences: false });
  assertScenery("avatar references off");

  // Illustrate button, boss splash, and an analyzer that ignored the one-name rule.
  chosen = "Lyra";
  await send({ subject: "choose" });
  assertShows("Lyra Vane", "the server chooses");
  assert.equal(choiceRequests().length, 1);
  assert.match(choiceRequests()[0]!.user, /never to be chosen: Sam Reed/u);
  assert.match(choiceRequests()[0]!.user, /<requested_picture>\nORIGINAL group shot/u, "the moment that was asked for");
  assert.doesNotMatch(choiceRequests()[0]!.user, /avatar|reference/iu, "the model is not told who has a picture");
  await send({ characters: ["Korr", "Lyra"] });
  assertShows("Lyra Vane", "several names are chosen between, not taken in order");
  assert.equal(choiceRequests().length, 1);
  chosen = 42;
  await send({ subject: "choose" });
  assertScenery("an unusable choice");

  failDescription = true;
  await send({ characters: ["Lyra"] });
  assertShows("Lyra Vane", "failed description");
  assert.match(imageRequests[0]!.prompt, /showing Lyra Vane alone/u);
  await send({ characters: ["Korr"] });
  assertScenery("failed description without a character");
  failDescription = false;
  descriptionReply = "<think>ORIGINAL group: Lyra defeats Korr while the guards surround them in the courtyard";
  await send({ characters: ["Lyra"] });
  assertShows("Lyra Vane", "a reply that is not JSON is not drawn");
  descriptionReply = null;

  // Prompt review: the preview's choice is final, and the reviewed text is not written again.
  chosen = "Lyra";
  const preview = await send({ subject: "choose" }, {}, "/api/game/generate-assets/preview");
  assert.equal(imageRequests.length, 0, "a preview draws nothing");
  assert.equal(preview.resolvedIllustration.subject, "resolved");
  assert.deepEqual(preview.resolvedIllustration.characters, ["Lyra Vane"]);
  chosen = "Mira";
  await send(preview.resolvedIllustration, { illustrationNarration: undefined });
  assertShows("Lyra Vane", "after prompt review");
  assert.equal(textRequests.length, 0, "no second choice or description");
  assert.ok(imageRequests[0]!.prompt.startsWith(preview.items[0].prompt), "the reviewed prompt is the one sent");
  chosen = null;
  const emptyPreview = await send({ subject: "choose" }, {}, "/api/game/generate-assets/preview");
  await send(emptyPreview.resolvedIllustration, { illustrationNarration: undefined });
  assertScenery("nobody survives prompt review");
  assert.equal(textRequests.length, 0);

  // A customised template that drops every line still gets the rule.
  const overrides = createPromptOverridesStorage(db);
  await overrides.upsert({ key: "game.sceneIllustration", template: "CUSTOM ${scenePrompt}", enabled: true });
  await send({ characters: ["Lyra"] });
  assert.match(imageRequests[0]!.prompt, /CUSTOM/u);
  assertShows("Lyra Vane", "customised template");

  await chats.patchMetadata(chat.id, { gameImageConnectionId: textOnly.id });
  await send({ characters: ["Lyra"] });
  assertScenery("an image service that ignores pictures");

  for (const [service, base] of [
    ["nanogpt", `${origin}/v1`],
    ["spicyapi", origin],
  ] as const) {
    const limitOf = (model: string) =>
      imageConnectionReferencePictureLimit({
        source: service,
        baseUrl: base,
        apiKey: "fixture",
        serviceHint: service,
        model,
      });
    assert.equal(await limitOf(service === "nanogpt" ? "no-pictures" : "fixture/no-picture"), 0, service);
    assert.equal(await limitOf(service === "nanogpt" ? "one-picture" : "fixture/with-picture"), 1, service);
  }
} finally {
  await app.close();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  await closeDB();
  rmSync(fixtureDir, { recursive: true, force: true });
}
