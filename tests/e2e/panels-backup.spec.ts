import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { cleanGitEnv, type GitHttpHost, startGitHttpHost } from "../helpers/gitHttpHost";
import { scratchDir } from "../helpers/scratchDirs";
import { GITHUB_STUB_KEY, type GitHubStub, seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { seedPersonalWorkspace } from "./personalFixtures";
import { settingsSection } from "./settings";
import { pressKey } from "./windowKeys";

/**
 * Backing up the panels (docs/personal-panels.md, "Backing up your panels"):
 * attach a repository from Settings' own request, see the install branch
 * arrive in it, then restore the panels on a computer that has none. The
 * repository is a bare folder served by a local `git http-backend` behind the
 * app's git endpoint (`INFINITARY_GIT_UPSTREAM_URL`), under a github.com
 * address and a made-up GitHub sign-in, so a backup takes the route a real one
 * does: the repository list and lookup, the public question, push rights and
 * the endpoint's one-operation key.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: cleanGitEnv() }).trim();

const mountedIds = (app: LaunchedApp) =>
  app.page.evaluate(() =>
    window.infinitary.plugins.personal.list().then((s) => s.extensions.map((e) => e.id)),
  );

let host: GitHttpHost | undefined;
let github: GitHubStub | undefined;

test.afterEach(async () => {
  await host?.close();
  await github?.close();
  host = undefined;
  github = undefined;
});

/** GitHub's repositories `octo/panels` and `octo/other`, bare, behind the endpoint's stand-in upstream. */
async function startGitHubWithRepositories() {
  const root = scratchDir("infinitary-e2e-backup-host-");
  const bare = (name: string) => {
    const dir = join(root, "octo", `${name}.git`);
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "--bare", "--initial-branch=main", ".");
    return dir;
  };
  const repositories = { panels: bare("panels"), other: bare("other") };
  host = await startGitHttpHost((authorization) => {
    const decoded = Buffer.from((authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    return decoded.endsWith(`:${GITHUB_STUB_KEY}`);
  });
  host.setRoot(root);
  github = await startGitHubStub();
  github.setProjects([
    { fullName: "octo/panels", private: true },
    { fullName: "octo/other", private: true },
    { fullName: "octo/open", private: false },
  ]);
  const env = { ...github.env, INFINITARY_GIT_UPSTREAM_URL: host.origin };
  return { repositories, env };
}

const openBackupSettings = async (app: LaunchedApp) => {
  await app.page.getByRole("button", { name: "Settings", exact: true }).click();
  await app.page.getByRole("tab", { name: "Panels", exact: true }).click();
  return settingsSection(app.page, "panels").locator("[data-panels-backup]");
};

const press = async (app: LaunchedApp, name: string) => {
  await pressKey(app.page.getByRole("button", { name, exact: true }), "Enter");
};

test("backs up the panels, then restores them where there are none", async () => {
  test.setTimeout(180_000);
  const { repositories, env } = await startGitHubWithRepositories();
  const remote = repositories.panels;

  const source = scratchDir("infinitary-e2e-backup-source-");
  const workspace = seedPersonalWorkspace(
    source,
    join(process.cwd(), "tests", "fixtures", "personal"),
  );
  seedGitHubSignIn(source);
  const first = await launchApp({ userDataDir: source, withMockProvider: true, env });
  try {
    await expect.poll(() => mountedIds(first), { timeout: 30_000 }).toContain("open-items");
    // The seeded panel is a file the app has not committed yet; a backup carries commits.
    git(workspace, "add", "--", "open-items");
    git(
      workspace,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.net",
      "commit",
      "-m",
      "seed open-items",
      "--",
      "open-items",
    );
    expect(git(remote, "for-each-ref", "refs/heads/installs")).toBe("");

    const backup = await openBackupSettings(first);
    await backup.getByLabel(m.settingsBackupRepositoryHint()).fill("octo/panels");
    await press(first, m.settingsBackupAttach());
    await expect(backup).toContainText(m.settingsBackupAttachedTo({ name: "octo/panels" }));
    await expect
      .poll(() => first.page.evaluate(() => window.infinitary.backup.view()), { timeout: 60_000 })
      .toMatchObject({
        failure: null,
        lastBackup: { branch: expect.stringMatching(/^installs\//) },
      });
  } finally {
    await first.close();
  }
  const branch = git(remote, "for-each-ref", "--format=%(refname)", "refs/heads/installs");
  expect(branch).toMatch(/^refs\/heads\/installs\/[^/]+\/(live|dev)-[0-9a-f]{4}$/);
  // The push went through the app's endpoint, which signed it with the app's GitHub sign-in.
  expect(host?.seen.some((each) => each.url.startsWith("/octo/panels.git/git-receive-pack"))).toBe(
    true,
  );
  // The app's own files stay out of what is backed up.
  const files = git(remote, "ls-tree", "-r", "--name-only", branch).split("\n");
  expect(files).toContain("open-items/panel.tsx");
  expect(files.filter((file) => file === "AGENTS.md" || file.startsWith(".claude/skills"))).toEqual(
    [],
  );

  const wiped = scratchDir("infinitary-e2e-backup-wiped-");
  seedGitHubSignIn(wiped);
  const second = await launchApp({ userDataDir: wiped, withMockProvider: true, env });
  try {
    expect(await mountedIds(second)).toEqual([]);
    // Restore reads only the attached repository or one the sign-in can write to.
    const backup = await openBackupSettings(second);
    await backup.getByLabel(m.settingsBackupRepositoryHint()).fill("octo/panels");
    await press(second, m.settingsBackupAttach());
    await expect(backup).toContainText(m.settingsBackupAttachedTo({ name: "octo/panels" }));

    await press(second, m.settingsBackupRestore());
    await press(second, m.settingsBackupFind());
    // The wiped install's own branch may already be listed beside the first install's.
    const saved = backup
      .locator("[data-backup-install]")
      .filter({ has: second.page.getByRole("checkbox", { name: "open-items" }) });
    await expect(saved).toHaveCount(1, { timeout: 60_000 });
    await pressKey(saved.getByRole("checkbox", { name: "open-items" }), "Space");
    await press(second, m.settingsBackupRestoreGo());
    await expect(backup).toContainText(m.backupRestored({ panels: "open-items" }));
    await expect.poll(() => mountedIds(second), { timeout: 30_000 }).toContain("open-items");
  } finally {
    await second.close();
  }
});

/**
 * Settings, Panels drives the same backup by keys (docs/keyboard.md, "An
 * end-to-end journey drives the feature by keys"): pick a repository from
 * the sign-in's own list, choose another, and stop; a public repository asks
 * first and nothing reaches it before the answer.
 */
test("attaches, changes and stops the backup from Settings by keys", async () => {
  test.setTimeout(180_000);
  const { repositories, env } = await startGitHubWithRepositories();

  const dir = scratchDir("infinitary-e2e-backup-keys-");
  seedPersonalWorkspace(dir, join(process.cwd(), "tests", "fixtures", "personal"));
  seedGitHubSignIn(dir);
  const app = await launchApp({ userDataDir: dir, withMockProvider: true, env });
  try {
    const { page } = app;
    const backup = await openBackupSettings(app);
    await expect(backup).toContainText(m.settingsBackupLead());

    // The list holds the repositories the sign-in can push to.
    const pick = backup.getByLabel(m.settingsBackupPick());
    await expect(pick.locator("option")).toHaveText([
      m.settingsBackupPick(),
      "octo/panels",
      "octo/other",
      "octo/open",
    ]);
    // A public repository asks again, and nothing reaches it until that is answered.
    await backup.getByLabel(m.settingsBackupRepositoryHint()).fill("octo/open");
    await press(app, m.settingsBackupAttach());
    await expect(
      backup.getByRole("button", { name: m.settingsBackupAttachAnyway(), exact: true }),
    ).toBeVisible();
    expect(host?.seen.filter((each) => each.url.startsWith("/octo/open.git"))).toEqual([]);
    expect(await page.evaluate(() => window.infinitary.backup.view())).toMatchObject({
      repository: null,
    });
    await pick.selectOption("octo/panels");
    await press(app, m.settingsBackupAttach());
    await expect(backup).toContainText(m.settingsBackupAttachedTo({ name: "octo/panels" }));
    await expect(
      backup.getByRole("button", { name: m.settingsBackupStop(), exact: true }),
    ).toBeVisible();

    await press(app, m.settingsBackupChoose());
    await backup.getByLabel(m.settingsBackupPick()).selectOption("octo/other");
    await press(app, m.settingsBackupAttach());
    await expect(backup).toContainText(m.settingsBackupAttachedTo({ name: "octo/other" }));
    await expect
      .poll(() => page.evaluate(() => window.infinitary.backup.view()), { timeout: 60_000 })
      .toMatchObject({
        failure: null,
        lastBackup: { branch: expect.stringMatching(/^installs\//) },
      });
    expect(git(repositories.other, "for-each-ref", "refs/heads/installs")).toMatch(
      /refs\/heads\/installs\//,
    );

    await press(app, m.settingsBackupStop());
    await expect(backup).toContainText(m.settingsBackupLead());
    expect(await page.evaluate(() => window.infinitary.backup.view())).toMatchObject({
      repository: null,
    });
  } finally {
    await app.close();
  }
});
