import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { cardBody } from "./frames";
import { launchApp } from "./launch";
import { regionShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import { endedCardPicks, SURVEY, WITHDRAW_PROMPT } from "./scenarios/endedCardPicks";
import {
  cardReply,
  cardSurface,
  clickInBody,
  expectCardSeen,
  expectEndedCard,
  showCard,
} from "./stack";

test("pictures", async () => {
  const dir = scratchDir("infinitary-ended-picks-");
  const db = openDatabase(dir);
  new CardStore(db).upsert({
    id: SURVEY.id,
    author: "firstmate",
    meta: "firstmate",
    title: SURVEY.title,
    priority: 20,
    status: "ready",
    createdAt: Date.now(),
    body: '<p>You asked me to plan the harbour survey. The boat is free on Thursday.</p><fieldset><legend>Which harbour?</legend><label><input type="radio" name="harbour" value="north"> North Basin</label><label><input type="radio" name="harbour" value="south"> South Basin</label></fieldset><label><input type="checkbox" name="tide" value="yes"> Keep the tide table</label>',
    actions: [{ id: "go", label: "Start the survey", default: true }],
  });
  db.close();
  const launched = await launchApp({
    userDataDir: dir,
    withMockProvider: true,
    scenarios: [endedCardPicks],
  });
  const { page } = launched;
  const shot = (n: string) => test.info().outputPath("evidence", n);
  try {
    await showCard(page, SURVEY.title);
    await expectCardSeen(page, SURVEY.title);
    await clickInBody(
      cardBody(page, SURVEY.title).getByRole("radio", { name: "South Basin", exact: true }),
    );
    await clickInBody(
      cardBody(page, SURVEY.title).getByRole("checkbox", {
        name: "Keep the tide table",
        exact: true,
      }),
    );
    await cardReply(page).field.pressSequentially("After the morning tide");
    await page.waitForTimeout(1500);
    await regionShot(cardSurface(page), shot("open.png"));
    await promptInput(page).fill(`${WITHDRAW_PROMPT} survey`);
    await promptInput(page).press("Enter");
    await expectEndedCard(page, SURVEY.title, { timeout: 30_000 });
    await page.waitForTimeout(1500);
    await regionShot(cardSurface(page), shot("ended.png"));
    await windowShot(page, shot("ended-window.png"));
    // A failed journey is the one whose pictures the run keeps.
    expect("pictures taken").toBe("kept");
  } finally {
    await launched.close();
  }
});
