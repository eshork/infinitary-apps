/**
 * A review's card keeps no yes (#2277, docs/delivery-rigor.md "What the
 * captain already allowed"): the captain picked that only the builder asks
 * whether a live check may run, on its own check card. The review's own
 * stopped call is the exception, and its yes is the reviewer's alone (#3264).
 * Each case sends a card through the callback the reviewer's card tool calls
 * and reads the cards, the kept yeses, the gate's answer and who heard.
 */

import type { Card } from "@shared/cards";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ActionGate } from "../policy/actionGateService";
import { gateAction } from "../policy/actionKinds";
import { actionKey } from "../policy/actionOrder";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

const CONSENT = {
  title: "Review: run one live sign-in check?",
  body: "<p>The change was never tried on the real service.</p>",
  actions: [
    { id: "yes", label: "Run it", default: true },
    { id: "no", label: "Leave it unproven" },
  ],
};
const COVERS = "One sign-in check with your own GitHub account";

/** A committed change and the independent review reading it, both conversations started. */
async function reviewed() {
  const builder = fakeCrewmate();
  const reviewer = fakeCrewmate();
  const h = setup(builder, { crewmates: [reviewer] });
  seedProject(h.db, {
    id: "sign-in",
    name: "sign-in",
    path: scratchDir("infinitary-sign-in-"),
    origin: "https://github.com/octo/sign-in.git",
    delivery: "direct-pr",
  });
  vi.mocked(h.workspace.branchHead).mockResolvedValue("a".repeat(40));
  const { taskId: builderId } = await h.supervisor.intake.commission({
    title: "Fix the sign-in check",
    intent: intentOf("fix the sign-in check"),
    repoId: "sign-in",
    shape: { rigor_ask: "reviewed" },
  });
  await vi.waitFor(() => expect(builder.promptCalls).toHaveLength(1));
  await reportTurn(builder, builderId, "Committed; the live check has not run.");
  const { taskId: reviewId } = await h.supervisor.intake.commission({
    title: "Review the sign-in check",
    intent: intentOf("fix the sign-in check"),
    shape: { review_of: builderId },
  });
  await vi.waitFor(() => expect(reviewer.promptCalls).toHaveLength(1));
  const cardsOf = (taskId: string): Card[] =>
    h.supervisor.cards.snapshot().filter((card) => card.taskId === taskId);
  const show = async (card: Record<string, unknown>) =>
    h.specs[1]?.onCard?.(card as Parameters<NonNullable<(typeof h.specs)[1]["onCard"]>>[0]);
  return { ...h, builder, reviewer, builderId, reviewId, cardsOf, show };
}

describe("a yes marked on a review's card", () => {
  it("is refused, naming the builder's check card, and leaves no card or yes behind", async () => {
    const h = await reviewed();
    const refused = h.show({ ...CONSENT, allows: { action: "yes", covers: COVERS } });
    await expect(refused).rejects.toThrow(
      /auto-fix finding on infinitary-task-axi report\.validation with kind review; .+ its own check card/,
    );
    await endTurn(h.reviewer, h.reviewId, "The review is recorded.");
    expect(h.cardsOf(h.reviewId)).toEqual([]);
    for (const id of [h.reviewId, h.builderId]) {
      expect(h.tasks.get(id)?.delivery?.allowanceOffers ?? []).toEqual([]);
      expect(h.tasks.get(id)?.delivery?.captainAllowances ?? []).toEqual([]);
    }
  });

  /** The review's card asking for its own stopped call, up on the stack. */
  async function stopped() {
    const h = await reviewed();
    const gate = new ActionGate({
      task: (id) => h.tasks.get(id),
      approval: () => ({ mode: "ask" }),
      grant: (id, key) => h.tasks.gateAllowances.find(id, key),
      spendGrant: (id, card, key) => h.tasks.gateAllowances.spend(id, card, key),
      transcript: () => [],
      trusted: async () => [],
      models: { allowsUse: () => false, decide: async () => ({}) },
      record: (id, record, text) => h.tasks.noteActionVerdict(id, record, text),
    });
    const call = gateAction(
      "claude",
      "Bash",
      { command: "npm publish --access public" },
      undefined,
    );
    expect(await gate.decide(h.reviewId, "local", call)).toMatchObject({ run: false });
    await h.show({
      ...CONSENT,
      allows: { action: "yes", covers: "Run the stopped command once", gate: actionKey(call) },
    });
    await endTurn(h.reviewer, h.reviewId, "The command waits on your yes.");
    const [card] = h.cardsOf(h.reviewId);
    if (!card) throw new Error("the review's card did not go up");
    return { ...h, gate, call, card };
  }

  it.each([
    { choice: "yes", label: "Run it", runs: true },
    { choice: "no", label: "Leave it unproven", runs: false },
  ])(
    "takes $choice for the review's own stopped call to the reviewer, never the builder",
    async ({ choice, label, runs }) => {
      const h = await stopped();
      const heard = (crewmate: typeof h.reviewer) =>
        crewmate.promptCalls.map(String).filter((prompt) => prompt.includes(`"${label}"`));
      h.supervisor.cardActions.act(h.card.id, choice, "chrome");
      await vi.waitFor(() => expect(heard(h.reviewer)).toHaveLength(1));
      await tick();
      expect(heard(h.builder)).toEqual([]);
      // The builder's own same call, stopped on its own task, is no part of the yes.
      expect(await h.gate.decide(h.builderId, "local", h.call)).toMatchObject({ run: false });
      expect(await h.gate.decide(h.reviewId, "local", h.call)).toMatchObject({ run: runs });
    },
  );

  it("leaves the stack with its review, whose finding cards stay for the builder", async () => {
    const h = await stopped();
    await h.show({ ...CONSENT, id: "finding", title: "Review: keep the old check?" });
    h.supervisor.cards.retireTaskCards(h.reviewId, "finished", { keepNotes: true });
    expect(h.cardsOf(h.reviewId).map((card) => card.title)).toEqual([
      "Review: keep the old check?",
    ]);
  });
});
