import { Session } from "node:inspector";
import { cpus } from "node:os";
import { expect, it, vi } from "vitest";
import { fakeClockEachTest, tick } from "../../../tests/helpers/firstmateHarness";
import { refusedInstall, SOL, TERRA } from "../../../tests/helpers/firstmateRefusal";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

fakeClockEachTest();

/**
 * The rule (docs/inbox.md, "Stuck at its provider"; the captain's pick "Ask
 * first: one press, and the model never changes unseen"): once its account
 * refused the first mate three times in a row in the same words, nothing but
 * the captain starts another try, each act of theirs starts one, and its
 * model changes only on their press.
 *
 * A bounded check on the real agent, its lane and its database: after a
 * message its account refused once, every order of four steps out of the seven
 * below. The expected tries are counted here from the rule's sentence.
 */
type Step = {
  name: string;
  /** What starts a try, if anything may. */
  event: "time" | "wake" | "restart" | "message" | "retry";
  /** How a try this step starts ends. */
  end: "refused" | "outage";
  /** The captain presses Move, when the card offers it, while this step's try runs. */
  moves?: true;
};
const STEPS: readonly Step[] = [
  { name: "time passes", event: "time", end: "refused" },
  { name: "time passes, then an outage", event: "time", end: "outage" },
  { name: "a wake", event: "wake", end: "refused" },
  { name: "a restart", event: "restart", end: "refused" },
  { name: "a message", event: "message", end: "refused" },
  { name: "a message, and Move during its try", event: "message", end: "refused", moves: true },
  { name: "Retry", event: "retry", end: "refused" },
];
const LENGTH = 4;

function* orders(length: number): Generator<Step[]> {
  if (length === 0) {
    yield [];
    return;
  }
  for (const rest of orders(length - 1)) for (const step of STEPS) yield [...rest, step];
}

type Frame = { functionName: string; url: string; lineNumber: number };
type Node = { id: number; callFrame: Frame; children?: number[] };
type Profile = { nodes: Node[]; samples: number[]; timeDeltas: number[] };

/** Self and inclusive milliseconds by function. */
function summary(profile: Profile): string {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map<number, number>();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parent.set(child, node.id);
  const nameOf = (frame: Frame) =>
    `${frame.functionName || "(anonymous)"} ${frame.url.replace(/^.*?\/(src|tests|node_modules)\//, "$1/")}:${frame.lineNumber + 1}`;
  const self = new Map<string, number>();
  const whole = new Map<string, number>();
  const files = new Map<string, number>();
  let total = 0;
  profile.samples.forEach((id, index) => {
    const ms = (profile.timeDeltas[index] ?? 0) / 1000;
    total += ms;
    const at = byId.get(id);
    if (!at) return;
    const own = nameOf(at.callFrame);
    self.set(own, (self.get(own) ?? 0) + ms);
    const file = own.slice(own.indexOf(" ") + 1).replace(/:\d+$/, "");
    files.set(file, (files.get(file) ?? 0) + ms);
    const seen = new Set<string>();
    for (let walk: number | undefined = id; walk !== undefined; walk = parent.get(walk)) {
      const node = byId.get(walk);
      if (!node) break;
      const name = nameOf(node.callFrame);
      if (!seen.has(name)) whole.set(name, (whole.get(name) ?? 0) + ms);
      seen.add(name);
    }
  });
  const top = (map: Map<string, number>, count: number) =>
    [...map]
      .sort((a, b) => b[1] - a[1])
      .slice(0, count)
      .map(([name, ms]) => `${ms.toFixed(0)} ${name}`)
      .join("\n");
  return `total ${total.toFixed(0)} ms\nSELF\n${top(self, 60)}\nFILES\n${top(files, 40)}\nWHOLE\n${top(whole, 160)}`;
}

const spent = new Map<string, { ms: number; count: number }>();
async function timed<T>(name: string, work: () => T | Promise<T>): Promise<T> {
  const from = performance.now();
  try {
    return await work();
  } finally {
    const entry = spent.get(name) ?? { ms: 0, count: 0 };
    entry.ms += performance.now() - from;
    entry.count += 1;
    spent.set(name, entry);
  }
}

it("asks the refused model again only for the captain, and moves only on their press", async () => {
  let checked = 0;
  const started = performance.now();
  const cpu = process.cpuUsage();
  const inspector = new Session();
  inspector.connect();
  const post = (method: string) =>
    new Promise<{ profile: Profile }>((resolve, reject) =>
      inspector.post(method, (error: Error | null, answer?: object) =>
        error ? reject(error) : resolve(answer as { profile: Profile }),
      ),
    );
  await post("Profiler.enable");
  console.log("PROBE cpu", cpus()[0]?.model, cpus().length);
  for (const order of orders(LENGTH)) {
    let t = await timed("install", () => refusedInstall());
    await timed("converse", () => t.agent.converse("which tasks are open?"));
    await timed("tick", () => tick());
    await timed("refuse", () => t.refuse());
    let inARow = 1;
    let chosen = SOL;
    const told: string[] = [];
    for (const { name, event, end, moves } of order) {
      told.push(name);
      const said = told.join(" -> ");
      if (event === "restart") {
        t.agent.dispose();
        const { db } = t;
        t = await timed("reinstall", () => refusedInstall({ db }));
      }
      const before = t.prompts().length;
      if (event === "time" || event === "restart") await timed("later", () => t.later());
      else if (event === "wake") await t.wake(`check the build ${told.length}`);
      else if (event === "message") {
        await timed("converse", () => t.agent.converse("are you there?"));
        await timed("tick", () => tick());
      } else {
        t.press("retry-firstmate");
        await timed("tick", () => tick());
      }
      const asked = event === "message" || event === "retry" || inARow < 3;
      expect(t.prompts().length - before, said).toBe(asked ? 1 : 0);
      const moved = moves === true && inARow >= 3 && chosen === SOL;
      if (moved) {
        t.press("move-flagship");
        await timed("tick", () => tick());
      }
      if (asked) {
        if (end === "refused") await timed("refuse", () => t.refuse());
        else await t.fail("upstream 529 overloaded");
        inARow = end === "refused" ? inARow + 1 : 0;
      }
      if (moved) {
        // The kept messages go to the chosen model at once, whose refusal is its first.
        chosen = TERRA;
        expect(t.prompts().length - before, said).toBe(2);
        expect(t.last().prompts.join("\n"), said).toContain("which tasks are open?");
        await timed("refuse", () => t.refuse());
        inARow = 1;
      }
      expect(t.prompts().length - before, said).toBe(moved ? 2 : asked ? 1 : 0);
      expect(t.settings.getFirstmateModel(), said).toEqual(chosen);
      if (asked) expect(t.last().modelRef(), said).toEqual(chosen);
      if (chosen === SOL)
        expect(new Set(t.sessions.map((session) => session.modelRef()?.id)), said).not.toContain(
          TERRA.id,
        );
    }
    if (inARow >= 3) {
      t.press("move-flagship");
      await timed("tick", () => tick());
      expect(t.settings.getFirstmateModel(), told.join(" -> ")).toEqual(TERRA);
      expect(t.last().modelRef(), told.join(" -> ")).toEqual(TERRA);
      expect(t.last().prompts.join("\n"), told.join(" -> ")).toContain("which tasks are open?");
    }
    t.agent.dispose();
    checked += 1;
    if (checked % 200 === 0) {
      const memory = process.memoryUsage();
      const used = process.cpuUsage(cpu);
      console.log(
        `PROBE ${checked} wall ${Math.round(performance.now() - started)} user ${Math.round(used.user / 1000)} system ${Math.round(used.system / 1000)} timers ${vi.getTimerCount()} rss ${memory.rss >> 20} heap ${memory.heapUsed >> 20} external ${memory.external >> 20} ${[...spent].map(([name, { ms, count }]) => `${name} ${count}x ${Math.round(ms)}`).join(", ")}`,
      );
      spent.clear();
      if (checked === 200 || checked === 2000) await post("Profiler.start");
      if (checked === 400 || checked === 2200)
        console.log(
          `PROBE PROFILE to ${checked}\n${summary((await post("Profiler.stop")).profile)}`,
        );
    }
  }
  expect(checked).toBe(STEPS.length ** LENGTH);
}, 1_200_000);
