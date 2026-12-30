import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { seedPersonalWorkspace } from "./personalFixtures";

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
