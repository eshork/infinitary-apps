import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { MERGE_WORDS } from "../../src/shared/vocabulary";
import { cleanGitEnv, type GitHttpHost, readAll, startGitHttpHost } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { send } from "./forgeSigninFixtures";
import { type GitHubStub, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { leaveSettings } from "./handoverCards";
import { type LaunchedApp, launchApp } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { openProject } from "./projects";
import { taskKey } from "./rails";
import { DESTINATION_STORY_MARKER, DESTINATION_STORY_TITLE, destinationStory } from "./scenarios/destinationStory";
import { showCard, shownCard } from "./stack";

/**
 * Observations, not a gate, of the app's source as released: a project whose
 * host refuses the app's own sign-in, cloned by the person in their own
 * terminal and kept on the computer. GitHub, the model and every sign-in are
 * stand-ins.
 */
const OUT = process.env.LAB_OUT as string;
const keep = (name: string, value: unknown) => {
  mkdirSync(OUT, { recursive: true });
  const file = join(OUT, "around.json");
  const all = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  all[name] = value;
  writeFileSync(file, JSON.stringify(all, null, 2));
  console.log(`LAB ${name}: ${JSON.stringify(value)}`);
};
/** Only for folders on this disk: a call that reaches a server in this process must be `asPerson`. */
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=Seed", "-c", "user.email=seed@localhost", ...args], { encoding: "utf8", env: cleanGitEnv(), timeout: 30_000, stdio: "pipe" }).trim();
const holds = (authorization: string | undefined, token: string) =>
  Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString().endsWith(`:${token}`);

let stops: (() => Promise<unknown>)[] = [];
test.afterEach(async () => {
  for (const stop of stops.reverse()) await stop().catch(() => undefined);
  stops = [];
});
const picture = (app: LaunchedApp, name: string) => app.page.screenshot({ path: join(OUT, `${name}.png`), timeout: 15_000 }).catch((error) => console.log(`no picture ${name}: ${error}`));

/** A host whose repositories only GitHub CLI's stand-in sign-in opens; the app's own is refused with `refusal`. */
async function organization(refusal: number): Promise<{ origin: string; root: string; host: GitHttpHost; bare: string; refused: string[] }> {
  const root = scratchDir("lab-organization-");
  const seed = join(root, "seed");
  const bare = join(root, "octo", "journey.git");
  mkdirSync(seed, { recursive: true });
  git(seed, "init", "-q", "--initial-branch=main");
  git(seed, "commit", "-q", "--allow-empty", "-m", "seed");
  execFileSync("git", ["clone", "-q", "--bare", seed, bare], { env: cleanGitEnv() });
  const host = await startGitHttpHost((authorization) => holds(authorization, "gho_cli_only"));
  host.setRoot(root);
  stops.push(() => host.close());
  const refused: string[] = [];
  const front: Server = createServer(async (req, res) => {
    await readAll(req);
    refused.push(`${req.method} ${req.url}${req.headers.authorization ? " with a sign-in" : ""}`);
    res.writeHead(refusal, { "content-type": "text/plain" });
    res.end(refusal === 404 ? "Repository not found." : "Refused for this sign-in.");
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", () => resolve()));
  stops.push(() => new Promise<void>((resolve) => front.close(() => resolve())));
  return { origin: `http://127.0.0.1:${(front.address() as AddressInfo).port}`, root, host, bare, refused };
}

/** The stand-in GitHub, except that it refuses the organization's project over its API too. */
async function refusingApi(github: GitHubStub, refusal: number, refused: string[]): Promise<Record<string, string>> {
  const base = github.env.INFINITARY_GITHUB_API_URL as string;
  const front: Server = createServer(async (req, res) => {
    const body = await readAll(req);
    if (/^\/repos\/octo\/journey(?![\w-])/.test(req.url ?? "") || (req.url === "/graphql" && body.includes("journey"))) {
      refused.push(`API ${req.method} ${req.url}`);
      res.writeHead(refusal, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: refusal === 404 ? "Not Found" : "Refused for this sign-in." }));
      return;
    }
    const answer = await fetch(`${base}${req.url}`, {
      method: req.method ?? "GET",
      headers: { authorization: req.headers.authorization ?? "", "content-type": req.headers["content-type"] ?? "application/json" },
      ...(body.length ? { body: new Uint8Array(body) } : {}),
    });
    res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", () => resolve()));
  stops.push(() => new Promise<void>((resolve) => front.close(() => resolve())));
  const origin = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
  return Object.fromEntries(Object.entries(github.env).map(([name, value]) => [name, value.replace(base, origin)]));
}

type Way = { name: string; refusal: 403 | 404; ssh: boolean; thisComputer: boolean; delivery: "local-only" | "direct-pr" };
const WAYS: Way[] = [
  { name: "HTTPS, kept on the computer, runs on this computer, 403", refusal: 403, ssh: false, thisComputer: true, delivery: "local-only" },
  { name: "SSH address, kept on the computer, Automatic, 404", refusal: 404, ssh: true, thisComputer: false, delivery: "local-only" },
  { name: "HTTPS, kept on the computer, runs on this computer, 404", refusal: 404, ssh: false, thisComputer: true, delivery: "local-only" },
  { name: "SSH address, pull requests, Automatic, 404", refusal: 404, ssh: true, thisComputer: false, delivery: "direct-pr" },
];

for (const [index, way] of WAYS.entries())
  test(way.name, async () => {
    test.setTimeout(420_000);
    const { origin, root, host, bare, refused } = await organization(way.refusal);
    const github = await startGitHubStub();
    stops.push(() => github.close());
    const api = await refusingApi(github, way.refusal, refused);
    const userDataDir = scratchDir("lab-around-");
    seedGitHubSignIn(userDataDir);
    // As a folder picker spells it: git and the app both compare the long name.
    const parent = realpathSync.native(scratchDir("lab-clone-"));
    const folder = join(parent, "journey");
    // The person's own SSH key: a stand-in for ssh runs git's command on this disk and notes it was asked.
    const slashed = realpathSync.native(root).replaceAll("\\", "/");
    writeFileSync(join(root, "ssh.sh"), `for last; do :; done\ncd "${slashed}" && echo "$last" >> ssh-calls.log && eval "git \${last#git-}"\n`);
    const sshSettings = [["core.sshCommand", `sh '${slashed}/ssh.sh'`], ["ssh.variant", "simple"]] as const;
    /** The person's own terminal, holding GitHub CLI's stand-in sign-in and their own SSH key. */
    const asPerson = (cwd: string, ...args: string[]) =>
      new Promise<{ ok: boolean; out: string }>((resolve) => {
        execFile(
          "git",
          [
            "-C", cwd,
            "-c", `http.extraHeader=Authorization: Basic ${Buffer.from("octo:gho_cli_only").toString("base64")}`,
            "-c", `url.${host.origin}/.insteadOf=https://github.com/`,
            ...sshSettings.flatMap(([key, value]) => ["-c", `${key}=${value}`]),
            ...args,
          ],
          { encoding: "utf8", env: cleanGitEnv(), timeout: 60_000 },
          (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout}${stderr}`.trim().slice(0, 500) }),
        );
      });
    const address = way.ssh ? "git@github.com:octo/journey.git" : "https://github.com/octo/journey.git";
    keep(`${way.name}: cloned in the person's terminal`, await asPerson(parent, "clone", "-q", address, folder));
    git(folder, "config", "user.name", "Person");
    git(folder, "config", "user.email", "person@localhost");
    if (way.ssh) for (const [key, value] of sshSettings) git(folder, "config", key, value);
    const app = await launchApp({
      withMockProvider: true,
      scenarios: [destinationStory(way.delivery === "local-only")],
      userDataDir,
      prepareHome: (home) =>
        writeFileSync(
          join(home, ".gitconfig"),
          `[user]\n\tname = Person\n\temail = person@localhost\n${way.ssh ? `[core]\n\tsshCommand = sh '${slashed}/ssh.sh'\n[ssh]\n\tvariant = simple\n` : ""}`,
        ),
      env: { ...api, INFINITARY_GIT_UPSTREAM_URL: origin },
    });
    stops.push(() => app.close());
    const { page } = app;
    const repo = () => page.evaluate(async () => (await window.infinitary.repos.list()).find((row) => row.name === "journey"));
    const detail = (key: string) =>
      page.evaluate(async (wanted) => {
        const row = (await window.infinitary.tasks.board()).tasks.find((each) => each.key === wanted);
        return row ? await window.infinitary.tasks.detail(row.id) : null;
      }, key);
    let key: string | undefined;
    try {
      const added = await page.evaluate((path) => window.infinitary.repos.setup({ kind: "adopt", path, name: "journey" }), folder).then((result) => ({ created: result.created }), (error) => String(error));
      keep(`${way.name}: what adding the folder answered`, added);
      await expect.poll(async () => Boolean(await repo()), { timeout: 20_000 }).toBe(true);
      const asAdded = await repo();
      const id = asAdded?.id as string;
      if (way.delivery !== asAdded?.delivery)
        await page.evaluate(([repoId, delivery]) => window.infinitary.repos.configure(repoId, { delivery, autonomy: false }), [id, way.delivery] as const);
      if (way.thisComputer) {
        // As the person does it: Settings, Projects, the project, Runs on.
        try {
          await page.getByRole("button", { name: "Settings", exact: true }).click({ timeout: 15_000 });
          await page.getByRole("tab", { name: "Projects", exact: true }).click({ timeout: 15_000 });
          const row = await openProject(page, id);
          const runsOn = row.getByRole("combobox", { name: "Runs on" });
          keep(`${way.name}: Runs on offers`, { now: await runsOn.inputValue({ timeout: 15_000 }), choices: await runsOn.locator("option").allInnerTexts() });
          await runsOn.selectOption("", { timeout: 15_000 });
          await expect.poll(async () => (await repo())?.runsOn, { timeout: 15_000 }).toBeNull();
          await picture(app, `around-${index}-runs-on`);
          await leaveSettings(page);
        } catch (error) {
          keep(`${way.name}: Runs on in Settings stopped at`, String(error).slice(0, 500));
          await page.evaluate((repoId) => window.infinitary.devices.runsOn(repoId, null), id);
          await page.keyboard.press("Escape");
          await page.keyboard.press("Escape");
        }
      }
      const set = await repo();
      keep(`${way.name}: the project`, { origin: set?.origin, delivery: set?.delivery, runsOn: set?.runsOn });
      const title = `journey ${DESTINATION_STORY_MARKER}`;
      await send(page, `${SPAWN_PROMPT_MARKER} ${title}`);
      key = await taskKey(page, title);
      const listed = () => page.evaluate(async (wanted) => (await window.infinitary.cards.list()).some((card) => card.title === wanted), DESTINATION_STORY_TITLE);
      if (way.delivery === "direct-pr") {
        const branches = () => git(bare, "for-each-ref", "--format=%(refname)").split(/\r?\n/);
        await expect.poll(() => branches().length, { timeout: 120_000 }).toBeGreaterThan(1).catch(() => undefined);
        keep(`${way.name}: branches on the host`, branches());
        await expect.poll(listed, { timeout: 45_000 }).toBe(true).catch(() => undefined);
        keep(`${way.name}: a merge card shown`, await listed());
        return;
      }
      await expect.poll(listed, { timeout: 150_000 }).toBe(true);
      await showCard(page, DESTINATION_STORY_TITLE);
      const card = shownCard(page, DESTINATION_STORY_TITLE);
      await expect(card).toBeVisible({ timeout: 30_000 });
      await picture(app, `around-${index}-card`);
      const merge = card.getByRole("button", { name: MERGE_WORDS.land, exact: true });
      await merge.click({ timeout: 20_000 }).catch(async (error) => {
        keep(`${way.name}: the pointer's press stopped at`, String(error).slice(0, 400));
        await merge.dispatchEvent("click");
      });
      await expect.poll(() => { try { return git(folder, "show", "main:meter.txt"); } catch { return ""; } }, { timeout: 60_000 }).toBe("reads on time");
      await expect.poll(async () => (await detail(key as string))?.status, { timeout: 30_000 }).toBe("done").catch(() => undefined);
      const done = await detail(key);
      keep(`${way.name}: merged on the computer`, { status: done?.status, closedReason: done?.closedReason, main: git(folder, "log", "--format=%s", "main").split(/\r?\n/) });
      keep(`${way.name}: sent up from the person's own terminal`, { push: await asPerson(folder, "push", "origin", "main"), onTheHost: git(bare, "log", "--format=%s", "main").split(/\r?\n/) });
      await picture(app, `around-${index}-merged`);
    } catch (error) {
      keep(`${way.name}: stopped at`, String(error).replace(/\u001b\[[0-9;]*m/g, "").slice(0, 900));
    } finally {
      const asked = join(root, "ssh-calls.log");
      keep(`${way.name}: what the person's SSH key was asked`, existsSync(asked) ? readFileSync(asked, "utf8").trim().split(/\r?\n/).slice(0, 20) : []);
      keep(`${way.name}: what the app asked the host with its own sign-in`, refused.slice(0, 30));
      keep(`${way.name}: cards`, await page.evaluate(async () => (await window.infinitary.cards.list()).map((card) => card.title)).catch(() => null));
      keep(`${way.name}: the window's words at the end`, (await page.evaluate(() => document.body.innerText).catch(() => "")).slice(0, 1200));
      if (key) writeFileSync(join(OUT, `around-${index}-task.json`), JSON.stringify(await detail(key).catch(() => null), null, 1));
      await picture(app, `around-${index}-end`);
    }
  });
