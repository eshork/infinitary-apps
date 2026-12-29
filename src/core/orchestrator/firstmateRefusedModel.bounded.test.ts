import { expect, it, vi } from "vitest";
import {
  fakeClockEachTest,
  type HarnessDatabase,
  tick,
} from "../../../tests/helpers/firstmateHarness";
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

type Act = Step & { asked: boolean; moved: boolean };

/** What each step of an order does, counted from the rule's sentence. */
function acts(order: readonly Step[]): Act[] {
  let inARow = 1;
  let moved = false;
  return order.map((step) => {
    const asked = step.event === "message" || step.event === "retry" || inARow < 3;
    const moves = step.moves === true && inARow >= 3 && !moved;
    if (asked) inARow = step.end === "refused" ? inARow + 1 : 0;
    if (moves) {
      moved = true;
      inARow = 1;
    }
    return { ...step, asked, moved: moves };
  });
}
const actsKey = (order: readonly Step[]) =>
  acts(order)
    .map(({ event, end, asked, moved }) => `${event}/${asked ? end : "-"}/${moved}`)
    .join(" ");

const words = (text: string) =>
  text
    .replace(
      /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*/g,
      "<day>",
    )
    .replace(/\b(AM|PM|just now)\b/g, "<at>")
    .replace(/\b[0-9a-f-]*\d[0-9a-f-]*\b/g, "#")
    .replace(/\d+/g, "#");

async function run(order: readonly Step[], traced?: string[]): Promise<void> {
  let t = refusedInstall();
  const kept = compileOnce ? keepStatements(t.db) : undefined;
  await t.agent.converse("which tasks are open?");
  await tick();
  await t.refuse();
  let inARow = 1;
  let chosen = SOL;
  const told: string[] = [];
  for (const { name, event, end, moves } of order) {
    told.push(name);
    const said = told.join(" -> ");
    if (event === "restart") {
      t.agent.dispose();
      t = refusedInstall({ db: t.db });
    }
    const before = t.prompts().length;
    if (event === "time" || event === "restart") await t.later();
    else if (event === "wake") await t.wake(`check the build ${told.length}`);
    else if (event === "message") {
      await t.agent.converse("are you there?");
      await tick();
    } else {
      t.press("retry-firstmate");
      await tick();
    }
    const asked = event === "message" || event === "retry" || inARow < 3;
    expect(t.prompts().length - before, said).toBe(asked ? 1 : 0);
    const moved = moves === true && inARow >= 3 && chosen === SOL;
    if (moved) {
      t.press("move-flagship");
      await tick();
    }
    if (asked) {
      if (end === "refused") await t.refuse();
      else await t.fail("upstream 529 overloaded");
      inARow = end === "refused" ? inARow + 1 : 0;
    }
    if (moved) {
      chosen = TERRA;
      expect(t.prompts().length - before, said).toBe(2);
      expect(t.last().prompts.join("\n"), said).toContain("which tasks are open?");
      await t.refuse();
      inARow = 1;
    }
    expect(t.prompts().length - before, said).toBe(moved ? 2 : asked ? 1 : 0);
    expect(t.settings.getFirstmateModel(), said).toEqual(chosen);
    if (asked) expect(t.last().modelRef(), said).toEqual(chosen);
    if (chosen === SOL)
      expect(new Set(t.sessions.map((session) => session.modelRef()?.id)), said).not.toContain(
        TERRA.id,
      );
    if (traced) {
      const card = t.card();
      traced.push(
        words(
          JSON.stringify({
            sent: t.prompts(),
            sessions: t.sessions.map((session) => session.modelRef()?.id),
            model: t.settings.getFirstmateModel(),
            waiting: t.waitingWords(),
            rows: t.rows().map((row) => [row.origin, row.attempts, row.failures, row.cuts]),
            card: card && [card.title, card.body, card.status, card.actions],
            feed: t.events.map((event) => event.type),
          }),
        ),
      );
    }
  }
  if (inARow >= 3) {
    t.press("move-flagship");
    await tick();
    expect(t.settings.getFirstmateModel(), told.join(" -> ")).toEqual(TERRA);
    expect(t.last().modelRef(), told.join(" -> ")).toEqual(TERRA);
    expect(t.last().prompts.join("\n"), told.join(" -> ")).toContain("which tasks are open?");
  }
  t.agent.dispose();
  if (kept) {
    counts.prepares += kept.asked;
    counts.compiled += kept.compiled;
  }
}

let compileOnce = false;
const counts = { prepares: 0, compiled: 0 };
/** Compiles each statement text once for this connection. */
function keepStatements(db: HarnessDatabase) {
  const seen = { asked: 0, compiled: 0 };
  const prepare = db.prepare;
  const texts = new Map<string, ReturnType<typeof prepare>>();
  db.prepare = function (this: HarnessDatabase, source: string) {
    seen.asked += 1;
    const held = texts.get(source);
    if (held && !held.busy) return held.reader ? held.raw(false).pluck(false).expand(false) : held;
    seen.compiled += 1;
    const statement = prepare.call(this, source);
    texts.set(source, statement);
    return statement;
  } as typeof prepare;
  return seen;
}

it("orders with the same acts leave the same trace", async () => {
  const traces = new Map<string, { order: string; trace: string[] }>();
  let checked = 0;
  let same = 0;
  let shown = 0;
  for (const order of orders(LENGTH)) {
    checked += 1;
    const key = actsKey(order);
    const trace: string[] = [];
    await run(order, trace);
    const named = order.map((step) => step.name).join(" -> ");
    const first = traces.get(key);
    if (!first) {
      traces.set(key, { order: named, trace });
      continue;
    }
    if (trace.join("\n") === first.trace.join("\n")) same += 1;
    else if (shown < 6) {
      shown += 1;
      const at = trace.findIndex((line, index) => line !== first.trace[index]);
      const a = trace[at] ?? "";
      const b = first.trace[at] ?? "";
      let from = 0;
      while (a[from] === b[from] && from < a.length) from += 1;
      console.log(
        `PROBE DIFFERS step ${at + 1}\n${named}\n${first.order}\n${a.slice(from - 120, from + 200)}\n${b.slice(from - 120, from + 200)}`,
      );
    }
  }
  const distinct = new Set([...traces.values()].map(({ trace }) => trace.join("\n")));
  console.log(
    `PROBE TRACES orders ${checked} acts ${traces.size} repeats ${checked - traces.size} same ${same} distinct traces ${distinct.size}`,
  );
}, 1_200_000);

it("times each set of acts once", async () => {
  const seen = new Set<string>();
  const once = [...orders(LENGTH)].filter((order) => {
    const key = actsKey(order);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const some = once.filter((_, index) => index % 6 === 0);
  for (const round of [1, 2, 3])
    for (const mode of ["as it is", "each statement compiled once"]) {
      compileOnce = mode !== "as it is";
      counts.prepares = 0;
      counts.compiled = 0;
      const from = process.cpuUsage();
      const at = performance.now();
      for (const order of some) await run(order);
      const used = process.cpuUsage(from);
      console.log(
        `PROBE TIME round ${round} ${mode}: ${some.length} of ${once.length} orders, wall ${Math.round(performance.now() - at)}, processor ${Math.round((used.user + used.system) / 1000)}, prepares ${counts.prepares}, compiled ${counts.compiled}`,
      );
    }
}, 1_200_000);
