// A Conversation's Source Chats section offers only other Conversations, and saves the picked chats and the number of
// days read in full.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { seedUIState } from "./ui-state-fixture.js";
import { drawerToggle, openChatSettings } from "./chat-settings-tools.js";

const APP_VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

test("a Conversation picks source chats and how many days to read in full", async ({ page, request }) => {
  const create = async (name: string, mode: "conversation" | "roleplay") => {
    const response = await request.post("/api/chats", { data: { name, mode, characterIds: [] } });
    expect(response.ok()).toBeTruthy();
    return ((await response.json()) as { id: string }).id;
  };
  const side = await create("Source picker side", "conversation");
  const main = await create("Source picker main", "conversation");
  const story = await create("Source picker story", "roleplay");
  try {
    await page.route("**/api/app-settings/ui", (route) => route.fulfill({ json: { value: "" } }));
    await seedUIState(page, {
      hasCompletedOnboarding: true,
      sidebarOpen: false,
      rightPanelOpen: false,
      chatHelpSeenModes: ["conversation", "roleplay", "game"],
    });
    await page.addInitScript(
      ({ chatId, version }) => {
        localStorage.setItem("marinara:whats-new:seen-version", version);
        localStorage.setItem("marinara-active-chat-id", chatId);
      },
      { chatId: side, version: APP_VERSION },
    );
    await page.goto("/");
    const settings = await openChatSettings(page);
    const section = settings.locator('[data-drawer="chat-context-sources"]');
    await drawerToggle(section).click();

    await section.getByPlaceholder("Search source chats…").fill("Source picker");
    await expect(section.getByText("Source picker story")).toHaveCount(0);
    await section.getByRole("button", { name: /Source picker main/ }).click();
    await expect(section.getByText(/Selected sources \(1\/50\)/)).toBeVisible();
    await expect
      .poll(async () =>
        ((await (await request.get(`/api/chats/${side}/context-sources`)).json()) as { sourceChatId: string }[]).map(
          (link) => link.sourceChatId,
        ),
      )
      .toEqual([main]);

    const days = section.getByLabel("Days read in full");
    await expect(days).toHaveValue("2");
    await days.fill("4");
    await days.press("Tab");
    await expect
      .poll(async () => {
        const { metadata } = (await (await request.get(`/api/chats/${side}`)).json()) as { metadata: unknown };
        const parsed = typeof metadata === "string" ? JSON.parse(metadata) : metadata;
        return (parsed as { sourceChatFullDays?: number }).sourceChatFullDays;
      })
      .toBe(4);
    await section.screenshot({ path: test.info().outputPath("source-chats.png") });
  } finally {
    await Promise.all([side, main, story].map((id) => request.delete(`/api/chats/${id}?force=true`)));
  }
});
