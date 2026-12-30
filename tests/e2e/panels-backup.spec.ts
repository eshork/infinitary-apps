import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { seedPersonalWorkspace } from "./personalFixtures";
import { settingsSection } from "./settings";
import { pressKey } from "./windowKeys";

/**
 * Backing up the panels (docs/personal-panels.md, "Backing up your panels"):
 * attach a repository from Settings' own request, see the install branch
 * arrive in it, then restore the panels on a computer that has none. The
 * repository is a bare folder on this computer, an address git pushes to as
 * it does to any other.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const mountedIds = (app: LaunchedApp) =>
  app.page.evaluate(() =>
    window.infinitary.plugins.personal.list().then((s) => s.extensions.map((e) => e.id)),
  );

test("backs up the panels, then restores them where there are none", async () => {
  const remote = scratchDir("infinitary-e2e-backup-remote-");
  git(remote, "init", "--bare", "--initial-branch=main", ".");

  const source = scratchDir("infinitary-e2e-backup-source-");
  const workspace = seedPersonalWorkspace(
    source,
    join(process.cwd(), "tests", "fixtures", "personal"),
  );
  const first = await launchApp({ userDataDir: source, withMockProvider: true });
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
    expect(await first.page.evaluate(() => window.infinitary.backup.view())).toMatchObject({
      repository: null,
      lastBackup: null,
    });
    expect(git(remote, "for-each-ref", "refs/heads/installs")).toBe("");

    const answer = await first.page.evaluate(
      (value) => window.infinitary.backup.attach({ how: "repository", value }),
      remote,
    );
    expect(answer.ok).toBe(true);
    await expect
      .poll(() => first.page.evaluate(() => window.infinitary.backup.view()), { timeout: 30_000 })
      .toMatchObject({
        failure: null,
        lastBackup: { branch: expect.stringMatching(/^installs\//) },
      });
  } finally {
    await first.close();
  }
  const branch = git(remote, "for-each-ref", "--format=%(refname)", "refs/heads/installs");
  expect(branch).toMatch(/^refs\/heads\/installs\/[^/]+\/(live|dev)-[0-9a-f]{4}$/);
  // The app's own files stay out of what is backed up.
  const files = git(remote, "ls-tree", "-r", "--name-only", branch).split("\n");
  expect(files).toContain("open-items/panel.tsx");
  expect(files.filter((file) => file === "AGENTS.md" || file.startsWith(".claude/skills"))).toEqual(
    [],
  );

  const wiped = scratchDir("infinitary-e2e-backup-wiped-");
  const second = await launchApp({ userDataDir: wiped, withMockProvider: true });
  try {
    expect(await mountedIds(second)).toEqual([]);
    // Restore reads only the attached repository, so the wiped install attaches first.
    const attached = await second.page.evaluate(
      (value) => window.infinitary.backup.attach({ how: "repository", value }),
      remote,
    );
    expect(attached.ok).toBe(true);
    const found = await second.page.evaluate(
      (repository) => window.infinitary.backup.installs(repository),
      remote,
    );
    const saved = found.installs.filter((each) => each.panels.includes("open-items"));
    expect(saved).toHaveLength(1);
    const restored = await second.page.evaluate(
      ({ repository, branch }) =>
        window.infinitary.backup.restore({ repository, branch, panels: ["open-items"] }),
      { repository: remote, branch: saved[0]?.branch ?? "" },
    );
    expect(restored.ok).toBe(true);
    await expect.poll(() => mountedIds(second), { timeout: 30_000 }).toContain("open-items");
  } finally {
    await second.close();
  }
});

/**
 * Settings, Panels drives the same backup by keys (docs/keyboard.md, "An
 * end-to-end journey drives the feature by keys"): attach a repository typed
 * as an address, choose another, and stop. The repository is a bare folder
 * reached by its path. Restore in Settings is not driven here: it lists the
 * attached repository only through the first test's request, and the GitHub
 * route that lists a signed-in account's repositories is covered by unit tests.
 */
test("attaches, changes and stops the backup from Settings by keys", async () => {
  const remote = scratchDir("infinitary-e2e-backup-keys-remote-");
  git(remote, "init", "--bare", "--initial-branch=main", ".");
  const other = scratchDir("infinitary-e2e-backup-keys-other-");
  git(other, "init", "--bare", "--initial-branch=main", ".");

  const dir = scratchDir("infinitary-e2e-backup-keys-");
  seedPersonalWorkspace(dir, join(process.cwd(), "tests", "fixtures", "personal"));
  const app = await launchApp({ userDataDir: dir, withMockProvider: true });
  try {
    const { page } = app;
    const press = async (name: string) => {
      await pressKey(page.getByRole("button", { name, exact: true }), "Enter");
    };
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Panels", exact: true }).click();
    const backup = settingsSection(page, "panels").locator("[data-panels-backup]");
    await expect(backup).toContainText(m.settingsBackupLead());

    await backup.getByLabel(m.settingsBackupRepositoryHint()).fill(remote);
    await press(m.settingsBackupAttach());
    await expect(backup).toContainText(m.settingsBackupAttachedTo({ name: remote }));
    await expect(
      backup.getByRole("button", { name: m.settingsBackupStop(), exact: true }),
    ).toBeVisible();

    await press(m.settingsBackupChoose());
    await backup.getByLabel(m.settingsBackupRepositoryHint()).fill(other);
    await press(m.settingsBackupAttach());
    await expect(backup).toContainText(m.settingsBackupAttachedTo({ name: other }));
    await expect
      .poll(() => page.evaluate(() => window.infinitary.backup.view()), { timeout: 30_000 })
      .toMatchObject({
        failure: null,
        lastBackup: { branch: expect.stringMatching(/^installs\//) },
      });
    expect(git(other, "for-each-ref", "refs/heads/installs")).toMatch(/refs\/heads\/installs\//);

    await press(m.settingsBackupStop());
    await expect(backup).toContainText(m.settingsBackupLead());
    expect(await page.evaluate(() => window.infinitary.backup.view())).toMatchObject({
      repository: null,
    });
  } finally {
    await app.close();
  }
});
