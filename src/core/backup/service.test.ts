import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedPersonalWorkspace } from "../personal/workspace";
import { APP_GIT_IDENTITY, git } from "../workspace/git";
import { machineSegment, nameSlug } from "./branch";
import { BackupRecordFile } from "./record";
import { PanelsBackup } from "./service";

// These tests chain real git and are not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const HARDWARE = "5C1A2B3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D";

/** A workspace seeded the way the app seeds it, with the design skill from this checkout. */
async function workspace() {
  const root = scratchDir("infinitary-backup-");
  const dir = join(root, "personal");
  await seedPersonalWorkspace({ dir, skillsSourceDir: process.cwd() });
  const remote = join(root, "remote.git");
  await git(root, ["init", "--bare", "-q", remote]);
  return { root, dir, remote };
}

async function commitPanel(dir: string, id: string, text: string) {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, "panel.tsx"), text);
  await git(dir, ["add", "-A", "--", id]);
  await git(dir, [...APP_GIT_IDENTITY, "commit", "-q", "-m", `change ${id}`, "--only", "--", id]);
}

async function backupOf(
  dir: string,
  root: string,
  overrides: Partial<ConstructorParameters<typeof PanelsBackup>[0]> = {},
) {
  let chain: Promise<unknown> = Promise.resolve();
  return new PanelsBackup({
    workspaceDir: dir,
    record: await BackupRecordFile.open(join(root, "panels-backup.json")),
    kind: "live",
    computerName: () => "Eric's MacBook Pro",
    hardwareId: async () => HARDWARE,
    write: (write) => {
      const run = chain.then(write, write);
      chain = run.catch(() => {});
      return run;
    },
    github: () => undefined,
    now: () => 1_798_000_000_000,
    delayMs: 20,
    ...overrides,
  });
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => Promise<boolean> | boolean, limitMs = 15_000) {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (await check()) return;
    await settle(25);
  }
  throw new Error("the awaited state never came");
}

describe("branch names", () => {
  it("slugs a computer's name and tags it with 4 hex of a salted hash", () => {
    expect(nameSlug("Eric's MacBook Pro")).toBe("eric-s-macbook-pro");
    const a = machineSegment({ computerName: "Mac", hardwareId: HARDWARE, repositoryId: "101" });
    expect(a).toMatch(/^mac-[0-9a-f]{4}$/);
    // The hash finds the computer again after a rename, and differs per repository.
    expect(
      machineSegment({ computerName: "Renamed", hardwareId: HARDWARE, repositoryId: "101" }),
    ).toMatch(new RegExp(`^renamed-${a.slice(4)}$`));
    expect(
      machineSegment({ computerName: "Mac", hardwareId: HARDWARE, repositoryId: "102" }),
    ).not.toBe(a);
  });
});

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Its slowest case, the stalled push, runs in about 3 s; five times, rounded up to 5 s.
vi.setConfig({ testTimeout: 15_000 });

describe("PanelsBackup", () => {
  it("pushes nothing and changes nothing in the workspace before a repository is attached", async () => {
    const { root, dir, remote } = await workspace();
    const backup = await backupOf(dir, root);
    const tracked = await git(dir, ["ls-files"]);
    await commitPanel(dir, "clock", "export default null;");
    backup.noteWrite();
    await settle(200);
    expect(await git(remote, ["for-each-ref"])).toBe("");
    const now = (await git(dir, ["ls-files"])).split("\n").sort();
    expect(now).toEqual([...tracked.split("\n"), "clock/panel.tsx"].sort());
    expect(backup.view()).toMatchObject({ repository: null, working: false, failure: null });
    backup.dispose();
  });

  it("attaches by untracking the app's files in one commit, then pushes main to this install's branch", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const before = await git(dir, ["ls-files", "--", ".claude/skills/infinitary-design"]);
    expect(before.split("\n").length).toBeGreaterThan(50);
    const backup = await backupOf(dir, root);
    const answer = await backup.attach({ how: "repository", value: remote });
    expect(answer.ok).toBe(true);
    await until(() => backup.view().lastBackup !== null);
    const branch = backup.view().lastBackup?.branch ?? "";
    expect(branch).toMatch(/^installs\/eric-s-macbook-pro-[0-9a-f]{4}\/live-[0-9a-f]{4}$/);
    const tree = await git(remote, ["ls-tree", "-r", "--name-only", `refs/heads/${branch}`]);
    expect(tree.split("\n")).toEqual(["clock/panel.tsx"]);
    expect(await git(dir, ["log", "-1", "--format=%s"])).toBe("stop tracking the app's own files");
    // Pushing by address wrote no remote and no tracking ref in the workspace.
    expect(await git(dir, ["remote"])).toBe("");
    expect(await git(dir, ["for-each-ref", "refs/remotes"])).toBe("");
    // The files stay on disk, only untracked.
    expect(await git(dir, ["ls-files", "--", "AGENTS.md"])).toBe("");
    expect(await git(dir, ["status", "--porcelain"])).toBe("");
    backup.dispose();
  });

  it("commits a heal after untracking: the app's files stay out, new panels go in", async () => {
    const { root, dir, remote } = await workspace();
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    // The app rewrites a managed file at the next start, as a new version would.
    writeFileSync(join(dir, "AGENTS.md"), "scribbled over");
    const healed = await seedPersonalWorkspace({
      dir,
      skillsSourceDir: process.cwd(),
      excludeManaged: true,
    });
    expect(healed.healed).toEqual(["AGENTS.md"]);
    expect(await git(dir, ["ls-files", "--", "AGENTS.md"])).toBe("");
    expect(await git(dir, ["status", "--porcelain"])).toBe("");
    await commitPanel(dir, "notes", "export default null;");
    expect(await git(dir, ["ls-tree", "--name-only", "HEAD"])).toBe("notes");
    backup.dispose();
  });

  it("lets a commit finish while a push is stalled, and runs one push at a time", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    // A remote that takes a while to accept, the way a slow network does.
    const hook = join(remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nsleep 2\n");
    chmodSync(hook, 0o755);
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().working);
    const started = Date.now();
    await commitPanel(dir, "notes", "export default null;");
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(backup.view().working).toBe(true);
    await until(() => !backup.view().working, 20_000);
    expect(backup.view().failure).toBeNull();
    backup.dispose();
  });

  it("stops on a refusal, says why, and never forces", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const branch = `refs/heads/${backup.view().lastBackup?.branch}`;
    const pushed = await git(remote, ["rev-parse", branch]);
    // Someone rewrote that branch on the remote: this install's next push would not fast-forward.
    const other = join(root, "other");
    await git(root, ["init", "-q", "-b", "main", other]);
    writeFileSync(join(other, "x"), "x");
    await git(other, ["add", "x"]);
    await git(other, [...APP_GIT_IDENTITY, "commit", "-q", "-m", "elsewhere"]);
    await git(other, ["push", "-q", "--force", remote, `HEAD:${branch}`]);
    const elsewhere = await git(remote, ["rev-parse", branch]);
    expect(elsewhere).not.toBe(pushed);
    await commitPanel(dir, "notes", "export default null;");
    backup.noteWrite();
    await until(() => backup.view().failure !== null);
    expect(backup.view().failure).toMatch(/rejected|non-fast-forward|fetch first|failed to push/i);
    expect(await git(remote, ["rev-parse", branch])).toBe(elsewhere);
    // A stopped backup schedules nothing more until the captain asks again.
    await commitPanel(dir, "later", "export default null;");
    backup.noteWrite();
    await settle(200);
    expect(await git(remote, ["rev-parse", branch])).toBe(elsewhere);
    backup.dispose();
  });

  it("starts its own branch when the workspace was made anew", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default null;");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    const first = backup.view().lastBackup?.branch;
    // A wipe: the workspace is seeded again with new history; the record stays.
    rmSync(dir, { recursive: true, force: true });
    await seedPersonalWorkspace({ dir, skillsSourceDir: process.cwd(), excludeManaged: true });
    await commitPanel(dir, "again", "export default null;");
    backup.noteWrite();
    await until(() => backup.view().lastBackup?.branch !== first);
    expect(backup.view().failure).toBeNull();
    backup.dispose();
  });
});

describe("restore", () => {
  it("lists installs with their panels and copies the picked panels in one commit", async () => {
    const { root, dir, remote } = await workspace();
    await commitPanel(dir, "clock", "export default 'clock';");
    await commitPanel(dir, "notes", "export default 'notes';");
    const backup = await backupOf(dir, root);
    await backup.attach({ how: "repository", value: remote });
    await until(() => backup.view().lastBackup !== null);
    backup.dispose();

    // A new computer: a fresh workspace and no record.
    const fresh = await workspace();
    const other = await backupOf(fresh.dir, fresh.root);
    const listed = await other.installs(remote);
    expect(listed.installs).toHaveLength(1);
    expect(listed.installs[0]?.panels).toEqual(["clock", "notes"]);
    const branch = listed.installs[0]?.branch ?? "";
    const before = await git(fresh.dir, ["rev-list", "--count", "HEAD"]);
    const answer = await other.restore({ repository: remote, branch, panels: ["clock"] });
    expect(answer).toEqual({ ok: true, text: "Restored clock." });
    expect(await git(fresh.dir, ["rev-list", "--count", "HEAD"])).toBe(String(Number(before) + 1));
    expect(await git(fresh.dir, ["show", "HEAD:clock/panel.tsx"])).toBe("export default 'clock';");
    expect(await git(fresh.dir, ["ls-files", "--", "notes"])).toBe("");
    // A restore adds and never overwrites what the workspace already has.
    writeFileSync(join(fresh.dir, "clock", "panel.tsx"), "mine");
    const again = await other.restore({ repository: remote, branch, panels: ["clock"] });
    expect(again.ok).toBe(false);
    other.dispose();
  });

  it("refuses an address that runs a command", async () => {
    const { root, dir } = await workspace();
    const backup = await backupOf(dir, root);
    const answer = await backup.attach({ how: "repository", value: "ext::sh -c touch% /tmp/x" });
    expect(answer.ok).toBe(false);
    expect(answer.text).toMatch(/owner\/name, or an address/);
    backup.dispose();
  });
});
