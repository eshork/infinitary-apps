import { execFileSync } from "node:child_process";
import { cpus, loadavg, totalmem } from "node:os";
import { basename } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { CardChoiceUnavailableError } from "../../src/core/orchestrator/cardActions";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { distantLink } from "../helpers/slowLink";
import { joinAsView } from "./joinView";
import { type LaunchedApp, launchApp } from "./launch";
import { measured, PERF_TAG } from "./perf";
import {
  cardLeave,
  cardReply,
  cardThread,
  noteDone,
  pagerAt,
  SHOWN_ENTRY,
  showCard,
  shownCard,
} from "./stack";
import { pressKey, pressWindowKey } from "./windowKeys";

/**
 * Card presses show at once (primitives/predicted-changes.md). The captain's
 * ask: "when i use my macbook to control my first mate on mac mini and i'm on
 * a slow network, almost every action i take has a delay. like clicking to put
 * aside a card, or click got it to dismiss a card, or click merge."
 *
 * Two apps on this Mac, each with its own data, as two of the captain's Macs;
 * the second controls the first mate on the first through a link this journey
 * holds and cuts. A press is made while the link carries nothing, so
 * what the window then shows can only be its own drawing.
 *
 * Promised result: a pressed card is gone, a reply is in its thread, with
 * nothing yet at the first mate's computer; once the link moves both windows
 * agree and each press was made once; a press refused or never made brings its
 * card back with the words. Data: first mate cards and a closed task's card.
 * Completion signal: the stage's shown card and the first mate's own card
 * list. Platform prerequisites: none beyond a desktop. Shared resources: none.
 */

const HOME = { INFINITARY_DEVICE_NAME: "Mac mini" };
const VIEW = { INFINITARY_DEVICE_NAME: "MacBook Pro" };
const DECISION = "Choose the survey's first harbour";
const NOTE = "The tide tables are in";
const MERGE = "Merge the harbour charts";
const CLOSED = "Close the winter survey";
const GO = "Use this harbour";
const PRESSED = "Merge it";
const ENDED = "Close the survey";
const ASKED = "Is the north basin free?";
const WORDS = "Start with the north basin";

type Seed = { id: string; title: string; button?: string; taskId?: string };

const CARDS: Seed[] = [
  { id: "decision", title: DECISION, button: GO },
  { id: "merge", title: MERGE, button: PRESSED },
  { id: "note", title: NOTE },
];

function seed(dir: string, cards: readonly Seed[]): void {
  const db = openDatabase(dir);
  try {
    const tasks = new TaskService({ db, strict: true });
    const store = new CardStore(db);
    cards.forEach((card, index) => {
      if (card.taskId) {
        seedTask(tasks, { id: card.taskId, title: "Winter survey", status: "completed" });
        tasks.close(card.taskId, { status: "done", reason: "finished", actor: "host" });
      }
      store.upsert({
        id: card.id,
        author: "firstmate",
        meta: "firstmate",
        title: card.title,
        ...(card.taskId ? { taskId: card.taskId } : {}),
        priority: 20,
        status: "ready",
        createdAt: Date.now() + index,
        body: "<p>The survey boat leaves on the morning tide.</p>",
        actions: card.button ? [{ id: "go", label: card.button, default: true }] : [],
      });
    });
  } finally {
    db.close();
  }
}

/** The first mate's own cards, asked on its computer: `aside`, `open`, or absent. */
const atHome = (home: LaunchedApp): Promise<Record<string, "open" | "aside">> =>
  home.page.evaluate(async () =>
    Object.fromEntries(
      (await window.infinitary.cards.list()).map((card) => [
        card.id,
        card.minimized ? ("aside" as const) : ("open" as const),
      ]),
    ),
  );

const inReach = (page: Page) =>
  expect(page.locator("[data-remote-control]")).toHaveAttribute("data-freshness", "live", {
    timeout: 30_000,
  });

/**
 * How often the window's link came back after a drop. A short drop leaves the
 * window reading "live" throughout, though a press made before the link is back
 * is refused.
 */
const timesBack = (page: Page) =>
  page.evaluate(async () => {
    const mac = await window.infinitary.devices.thisMac();
    return mac.role === "view" ? (mac.linkBack ?? 0) : 0;
  });

/** The three seeded cards stand on the stage in the order they came. */
async function expectOrder(page: Page): Promise<void> {
  for (const [index, { title }] of CARDS.entries()) {
    await showCard(page, title);
    await expect(pagerAt(page, index + 1, CARDS.length)).toBeVisible();
  }
}

const button = (page: Page, title: string, name: string) =>
  shownCard(page, title).getByRole("button", { name, exact: true });

async function twoComputers(
  cards: readonly Seed[],
  link: { roundTripMs: number; loss?: number } = { roundTripMs: 0 },
) {
  const userDataDir = scratchDir("infinitary-card-presses-");
  seed(userDataDir, cards);
  const start = () => launchApp({ userDataDir, withMockProvider: true, env: HOME });
  const home = await start();
  let between: Awaited<ReturnType<typeof distantLink>> | undefined;
  try {
    const view = await joinAsView(home, VIEW, async (at) => {
      between = await distantLink(at, link);
      return between.at;
    });
    const through = between as unknown as Awaited<ReturnType<typeof distantLink>>;
    const two = {
      home,
      view,
      page: view.page,
      link: through,
      /** The first mate's computer goes, so no address of its answers, while `during` runs. */
      without: async (during: () => Promise<void>) => {
        await two.home.close();
        await during();
        two.home = await start();
      },
      close: async () => {
        through.release();
        await view.close();
        await through.close();
        await two.home.close();
      },
    };
    return two;
  } catch (error) {
    await between?.close();
    await home.close();
    throw error;
  }
}



/**
 * INF-10343 read 1,335 ms from a press to its card leaving on a link of 190 ms
 * and 2% loss; the approved plan asks for 100 ms, by mouse and by keyboard.
 */
const PRESS_BUDGET_MS = 100;
const ROUNDS = 3;
const PRESSES = 9;
const legTitle = (index: number) => `Leg ${index + 1} of the survey`;

/** Ms from the page hearing the press to the frame that no longer shows the card. */
async function leavesAfter(page: Page, title: string, press: () => Promise<void>): Promise<number> {
  const left = await page.evaluateHandle(
    ({ shown, title }) => {
      const drawn = () =>
        document.querySelector(`${shown} section[aria-label=${JSON.stringify(title)}]`) !== null;
      if (!drawn()) throw new Error(`${title} is not the shown card`);
      return {
        after: new Promise<number>((resolve) => {
          const heard = (event: Event) => {
            for (const kind of ["click", "keydown"]) removeEventListener(kind, heard, true);
            const look = () =>
              drawn() ? requestAnimationFrame(look) : resolve(performance.now() - event.timeStamp);
            requestAnimationFrame(look);
          };
          for (const kind of ["click", "keydown"]) addEventListener(kind, heard, true);
        }),
      };
    },
    { shown: SHOWN_ENTRY, title },
  );
  await press();
  return left.evaluate(({ after }) => after);
}

const REPEATS = 3;
const load = (when: string) =>
  console.log(`[load] ${when}: ${loadavg().map((n) => n.toFixed(2)).join(" ")} on ${cpus().length} processors`);
function busiest(when: string): void {
  const rows = execFileSync("ps", ["-Ao", "pcpu=,comm="], { encoding: "utf8" })
    .split("\n")
    .map((row) => row.trim().match(/^([\d.]+)\s+(.+)$/))
    .filter((row) => row !== null)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 5);
  console.log(`[busy] ${when}: ${rows.map((row) => `${basename(row[2] ?? "")} ${row[1]}%`).join(", ")}`);
}
/** The build's load leaves the one-minute average within five minutes. */
async function settle(): Promise<void> {
  const until = Date.now() + 300_000;
  while ((loadavg()[0] ?? 0) > cpus().length / 2 && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 5_000));
}

test("a pressed card leaves within a tenth of a second on a distant link", {
  tag: PERF_TAG,
}, async () => {
  test.setTimeout(1_800_000);
  console.log(`[machine] ${cpus()[0]?.model}, ${cpus().length} processors, ${Math.round(totalmem() / 2 ** 30)} GB`);
  load("after the build");
  await settle();
  for (let repeat = 1; repeat <= REPEATS; repeat++) {
  load(`repeat ${repeat} before its apps`);
  busiest(`repeat ${repeat} before its apps`);
  const { home, page, close } = await twoComputers(
    Array.from({ length: ROUNDS * PRESSES }, (_, index) => ({
      id: `leg-${index + 1}`,
      title: legTitle(index),
      ...(index % PRESSES < 5 ? { button: GO } : {}),
    })),
    { roundTripMs: 190, loss: 0.02 },
  );
  try {
    load(`repeat ${repeat} before its presses`);
    const own = home.page;
    const times: number[] = [];
    const aside: Record<string, "aside"> = {};
    for (let round = 0; round < ROUNDS; round++) {
      const presses: { press: (title: string) => Promise<void>; on?: Page; aside?: true }[] = [
        { press: () => cardLeave(page).click(), aside: true },
        { press: () => pressKey(cardLeave(page), "Enter"), aside: true },
        { press: (title) => button(page, title, GO).click() },
        { press: (title) => pressKey(button(page, title, GO), "Enter") },
        // The first mate's own window takes the same path.
        { press: (title) => button(own, title, GO).click(), on: own },
        { press: () => noteDone(page).click() },
        { press: () => pressKey(noteDone(page), "Enter") },
        { press: () => cardLeave(own).click(), on: own, aside: true },
        { press: () => pressKey(noteDone(own), "Enter"), on: own },
      ];
      expect(presses).toHaveLength(PRESSES);
      for (const [at, { press, on = page, aside: leaves }] of presses.entries()) {
        const index = round * PRESSES + at;
        const title = legTitle(index);
        await showCard(on, title);
        const ms = await leavesAfter(on, title, () => press(title));
        times.push(ms);
        console.log(`[one] repeat ${repeat} press ${index + 1} kind ${at + 1} ${ms.toFixed(1)} ms`);
        if (leaves) aside[`leg-${index + 1}`] = "aside";
        test.info().annotations.push({ type: title, description: `${ms.toFixed(1)} ms` });
      }
    }
    load(`repeat ${repeat} after its presses`);
    busiest(`repeat ${repeat} after its presses`);
    measured("card press to card gone at 190 ms and 2% loss", times, PRESS_BUDGET_MS);
    // Fast, and done: the first mate has every press, and the cards put aside are the only ones left.
    await expect.poll(() => atHome(home), { timeout: 30_000 }).toEqual(aside);
  } finally {
    await close();
  }
  }
});
