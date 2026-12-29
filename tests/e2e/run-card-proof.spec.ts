import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { regionShot } from "./pictures";
import { showCard, shownCard, stageAtRest } from "./stack";

const release = {
  kind: "automation" as const,
  ruleId: "r-release-path",
  name: "Release path failures on main",
  run: 7,
};
const intake = { kind: "automation" as const, ruleId: "r-intake", name: "Outside intake", run: 8 };
const report = (taskId: string) => ({ kind: "report" as const, taskId });

test("shows each question under the heading it is about", async ({}, info) => {
  const userDataDir = scratchDir("infinitary-run-card-proof-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const store = new CardStore(db);
  const real = Date.now;
  const now = real();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(22, 59, 0, 0);

  const task = (
    id: string,
    title: string,
    from: Parameters<typeof tasks.capture.saveOrigin>[1],
    at: number,
  ) => {
    const worktreeDir = join(userDataDir, "worktrees", id);
    mkdirSync(worktreeDir, { recursive: true });
    seedTask(tasks, {
      id,
      title,
      status: "idle",
      worktreeDir,
      shape: { kind: "implement", internal_step: true },
    });
    Date.now = () => at;
    try {
      tasks.capture.saveOrigin(id, from, true);
    } finally {
      Date.now = real;
    }
  };
  const ask = (
    id: string,
    taskId: string,
    title: string,
    body: string,
    labels: string[],
    n: number,
  ) =>
    store.upsert({
      id,
      taskId,
      author: "crewmate",
      title,
      meta: "crewmate",
      body: `<p>${body}</p>`,
      priority: 30,
      actions: labels.map((label, i) => ({
        id: `pick-${i}`,
        label,
        ...(i ? {} : { default: true }),
      })),
      status: "ready",
      createdAt: now + n,
    });

  // Yesterday's run: its own question, one filed after that task's report, and one after a fix's report.
  const then = yesterday.getTime();
  task("probe", "Reproduce the failed release", release, then);
  ask(
    "card-probe",
    "probe",
    "Run the signed build again?",
    "The failure needs one more signed build to read.",
    ["Run it", "Leave it"],
    1,
  );
  task("log", "Read the failed release's log", report("probe"), then);
  ask(
    "card-log",
    "log",
    "Keep the failed build's files for a week?",
    "They hold the only copy of the failure.",
    ["Keep them", "Let them go"],
    2,
  );
  task("fix", "Keep approvals when a direction reads unsure", report("probe"), then);
  tasks.delivery.recordChangeEvidence("fix", { changeLabel: "inf/keep-approvals" });
  task("score", "Score a yes-or-no merge question", report("fix"), then);
  ask(
    "card-score",
    "score",
    "Score the merge question on the small model?",
    "The scoring sends 40 saved questions to a model you already use.",
    ["Score it", "Skip the score"],
    3,
  );

  // Today's run: its own question, and one a task asks after a reply on its earlier card.
  task("issue", "Answer the export issue", intake, now);
  ask(
    "card-issue",
    "issue",
    "Which reply goes on the export issue?",
    "Two replies are drafted.",
    ["The short one", "The long one"],
    4,
  );
  task("theme", "Look into the theme request", intake, now);
  ask(
    "card-theme-first",
    "theme",
    "Start the theme request?",
    "It asks for a warmer dark theme.",
    ["Start it", "Leave it"],
    -60_000,
  );
  store.appendMessage({
    cardId: "card-theme-first",
    who: "captain",
    text: "Would a contrast setting serve more people?",
    at: now - 30_000,
  } as never);
  store.resolve("card-theme-first", "pick-0");
  ask(
    "card-theme",
    "theme",
    "Try a contrast setting on three screens?",
    "A trial shows whether it serves more people.",
    ["Try it", "Skip the trial"],
    5,
  );
  db.close();

  const { app, page, close } = await launchApp({ userDataDir, withMockProvider: true });
  try {
    await resizeWindow(app, page, { width: 1280, height: 900 });
    const read = async () =>
      (await page.evaluate(() => window.infinitary.cards.list())).map((card) => ({
        id: card.id,
        heading: card.title,
        rows: [...card.body.matchAll(/data-inf-run-row="([^"]+)"/g)].map((match) => match[1]),
      }));
    await expect.poll(async () => (await read()).length).toBeGreaterThan(1);
    const stack = await read();
    const dir = info.outputPath("evidence");
    mkdirSync(dir, { recursive: true });
    const clock = (at: number) =>
      new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(at);
    writeFileSync(
      join(dir, "stack.json"),
      JSON.stringify(
        { openedAt: new Date(now).toString(), releaseRan: yesterday.toString(), stack },
        null,
        2,
      ),
    );
    console.log("stack", JSON.stringify(stack));
    for (const card of stack) {
      await showCard(page, card.heading);
      await stageAtRest(page);
      await regionShot(shownCard(page, card.heading), join(dir, `${card.id}.png`));
    }
    const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(
      yesterday,
    );
    const byId = Object.fromEntries(stack.map((card) => [card.id, card]));
    expect(byId["card-run-r-release-path"]).toMatchObject({
      heading: `Release path failures on main · ${day}, ${clock(then)}`,
      rows: ["card-probe", "card-log"],
    });
    expect(byId["card-run-r-intake"]?.rows).toEqual(["card-issue"]);
    expect(byId["card-run-r-intake"]?.heading).toMatch(/^Outside intake · \d{1,2}:\d{2}\s[AP]M$/);
    expect(stack.map((card) => card.id).sort()).toEqual([
      "card-run-r-intake",
      "card-run-r-release-path",
      "card-score",
      "card-theme",
    ]);
  } finally {
    await close();
  }
});
