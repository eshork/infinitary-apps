// Throwaway probe, never committed.
import { expect, type Page, test } from "@playwright/test";
import { type LaunchedApp, launchApp } from "./launch";
import { atRest } from "./layout";
import { MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, startMockProvider } from "./mockProvider";
import { themed, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import { COST_LIMIT_MARKER, costLimitCrew } from "./scenarios/costLimit";
import { pressKey } from "./windowKeys";
import { showCard, shownCard } from "./stack";

const ROUNDS = Number(process.env.TINT_ROUNDS ?? 14);
const SIDE = process.env.TINT_SIDE ?? "SIDE_NAME";

async function backing(page: Page): Promise<number> {
  const png = (await windowShot(page)).toString("base64");
  return page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let n = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] === 0x12 && data[i + 1] === 0x12 && data[i + 2] === 0x12) n++;
    return n;
  }, png);
}

const ARMS = ["quick", "dwell", "menu", "menu-noshot", "page-first", "frame-first", "late"] as const;
const FULL = 500;

/** Each arm goes dark, light, dark again and reads the block; only what happens in light and at the last switch differs. */
async function flip(run: LaunchedApp, title: string) {
  const { app, page } = run;
  const menu = shownCard(page, title).locator("[data-allow-menu]");
  const hasMenu = async () => (await menu.count()) > 0;
  const got = Object.fromEntries(ARMS.map((arm) => [arm, { hit: 0, of: 0 }])) as Record<(typeof ARMS)[number], { hit: number; of: number }>;
  const pin = (scheme: string) =>
    page.evaluate(
      (scheme) =>
        new Promise<void>((done) => {
          for (const f of document.querySelectorAll("iframe")) f.style.colorScheme = scheme;
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
      scheme,
    );
  let reloads = 0;
  const totals = (rounds: number) =>
    `${process.platform} ${SIDE} after ${rounds} rounds: ${ARMS.map((arm) => `${arm} ${got[arm].hit}/${got[arm].of}`).join(", ")}`;
  for (let round = 0; round < ROUNDS; round++) {
    for (const arm of ARMS) {
      if (reloads++) {
        await page.reload();
        await expect.poll(async () => (await page.evaluate(async () => (await window.infinitary.cards.list()).map((c) => c.title)).catch(() => [])).includes(title), { timeout: 30_000 }).toBe(true);
      }
      await showCard(page, title);
      if (arm.startsWith("menu") && !(await hasMenu())) continue;
      await themed(app, page, "dark");
      await backing(page);
      await themed(app, page, "light");
      if (arm.startsWith("menu")) {
        await pressKey(menu, "ArrowDown");
        await expect(page.getByRole("menu").first()).toBeVisible();
        await atRest(page.getByRole("menu").first());
        if (arm === "menu") await windowShot(page);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("menu")).toHaveCount(0);
      } else if (arm !== "quick") {
        await windowShot(page);
        await page.waitForTimeout(500);
      }
      if (arm === "page-first") await pin("dark");
      if (arm === "frame-first" || arm === "late") await pin("light");
      if (arm === "late")
        await page.evaluate(() => {
          const seen = new MutationObserver(() => {
            seen.disconnect();
            requestAnimationFrame(() => requestAnimationFrame(() => {
              for (const f of document.querySelectorAll("iframe")) f.style.colorScheme = "";
            }));
          });
          seen.observe(document.body, { attributeFilter: ["data-theme"] });
        });
      await themed(app, page, "dark");
      if (arm === "frame-first") await pin("dark");
      await page.waitForTimeout(400);
      got[arm].of++;
      if ((await backing(page)) > FULL) {
        got[arm].hit++;
        const inside = await Promise.all(page.frames().slice(1).map((f) => f.evaluate(() => `${getComputedStyle(document.documentElement).colorScheme}/${matchMedia("(prefers-color-scheme: dark)").matches}/${innerWidth}x${innerHeight}`).catch(() => "x")));
        const main = await app.evaluate(async ({ BrowserWindow }) => {
          const w = BrowserWindow.getAllWindows().find((one) => one.isVisible()) ?? BrowserWindow.getAllWindows()[0];
          const b = (await w!.webContents.capturePage()).toBitmap();
          let n = 0;
          for (let i = 0; i < b.length; i += 4) if (b[i] === 0x12 && b[i + 1] === 0x12 && b[i + 2] === 0x12) n++;
          return n;
        });
        console.log(`HIT ${process.platform} ${SIDE} ${arm} ${round} capturePage ${main} frames ${inside.join(",")}`);
      }
    }
    console.log(`TOTAL ${totals(round + 1)}`);
  }
}

test.setTimeout(3_300_000);

test("cost", async () => {
  const provider = await startMockProvider({
    scenarios: [costLimitCrew],
    inputTokens: (body) =>
      body.includes(COST_LIMIT_MARKER) && body.includes("You are a crewmate") ? 50_000 : undefined,
  });
  const run = await launchApp({
    reuseMockProvider: provider,
    modelsJson: (port: number) => {
      const config = JSON.parse(mockModelsJson(port));
      config.providers[MOCK_PROVIDER_ID].models[0].cost = { input: 30, output: 0, cacheRead: 0, cacheWrite: 0 };
      return JSON.stringify(config);
    },
  });
  try {
    await run.page.evaluate(() => window.infinitary.settings.setCostLimit({ usd: 1 }));
    const input = promptInput(run.page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${COST_LIMIT_MARKER}`);
    await input.press("Enter");
    let title = "";
    await expect
      .poll(async () => {
        const all = await run.page.evaluate(async () => (await window.infinitary.cards.list()).map((c) => c.title));
        title = all.find((t) => /limit/i.test(t)) ?? "";
        return title;
      }, { timeout: 90_000 })
      .toMatch(/limit/i);
    await flip(run, title);
  } finally {
    await run.close();
    await provider.close();
  }
});
