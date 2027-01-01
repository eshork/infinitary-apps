import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { type PersonalManifest, personalManifestSchema } from "@shared/personal/manifest";
import { isPanel } from "../personal/liveWorkspace";
import { APP_GIT_IDENTITY, git } from "../workspace/git";
import { INSTALLS_PREFIX } from "./branch";
import { backupFailure } from "./failure";
import { PUSH_LIMIT_MS } from "./push";
import { BackupRefusal } from "./repository";

export type BackupInstall = {
  /** The branch without `refs/heads/`, which a restore names back. */
  branch: string;
  commit: string;
  /** The computer's name as its branch spells it, without the tag after it. */
  computer: string;
  /** A development build's install. */
  development: boolean;
  /** The head commit's date, in ms. */
  at: number;
  /** The panel folders the branch holds. */
  panels: string[];
};

/** The panel folders a tree holds, from its file list. */
export function panelsIn(files: readonly string[]): string[] {
  const top = new Map<string, string[]>();
  for (const file of files) {
    const at = file.indexOf("/");
    if (at < 0) continue;
    const id = file.slice(0, at);
    top.set(id, [...(top.get(id) ?? []), file.slice(at + 1)]);
  }
  return [...top]
    .filter(([id, inside]) =>
      isPanel(
        id,
        inside.filter((name) => !name.includes("/")),
      ),
    )
    .map(([id]) => id)
    .sort();
}

/** Reads and fetches in a scratch repository, which never holds anything of the workspace's. */
async function inScratch<T>(use: (scratch: string) => Promise<T>): Promise<T> {
  const scratch = await mkdtemp(join(tmpdir(), "infinitary-backup-"));
  try {
    await git(scratch, ["init", "--bare", "-q"]);
    return await use(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * A listing needs only each head. A restore fetches whole history, since
 * the workspace takes the commit from the scratch repository and a shallow
 * one would make the workspace shallow too.
 */
async function fetchInstalls(
  scratch: string,
  address: string,
  history: "heads" | "whole",
  branch?: string,
): Promise<void> {
  try {
    await git(
      scratch,
      [
        "fetch",
        "-q",
        "--no-tags",
        ...(history === "heads" ? ["--depth=1"] : []),
        address,
        branch
          ? `+refs/heads/${branch}:refs/heads/${branch}`
          : `+${INSTALLS_PREFIX}*:${INSTALLS_PREFIX}*`,
      ],
      { timeoutMs: PUSH_LIMIT_MS },
    );
  } catch (caught) {
    throw new BackupRefusal(backupFailure(caught));
  }
}

async function readInstalls(scratch: string): Promise<BackupInstall[]> {
  const rows = await git(scratch, [
    "for-each-ref",
    "--format=%(refname)%09%(objectname)%09%(committerdate:unix)",
    INSTALLS_PREFIX,
  ]);
  const installs: BackupInstall[] = [];
  for (const row of rows.split("\n").filter(Boolean)) {
    const [ref = "", commit = "", seconds = "0"] = row.split("\t");
    const files = (await git(scratch, ["ls-tree", "-r", "--name-only", commit])).split("\n");
    const branch = ref.slice("refs/heads/".length);
    const [, machine = "", install = ""] = branch.split("/");
    installs.push({
      branch,
      commit,
      computer: machine.replace(/-[0-9a-f]{4}$/, ""),
      development: install.startsWith("dev-"),
      at: Number(seconds) * 1000,
      panels: panelsIn(files.filter(Boolean)),
    });
  }
  return installs.sort((a, b) => b.at - a.at);
}

/** Every install the repository holds, newest first, with the panel folders its head carries. */
export function listInstalls(address: string): Promise<BackupInstall[]> {
  return inScratch(async (scratch) => {
    await fetchInstalls(scratch, address, "heads");
    return readInstalls(scratch);
  });
}

/** What a panel of the install's head asks for: its manifest's grants, and whether a `server.ts` runs in the background. */
async function panelAsks(
  scratch: string,
  commit: string,
  id: string,
): Promise<{ asks: string[]; background: boolean }> {
  const manifest: PersonalManifest = await git(scratch, ["show", `${commit}:${id}/manifest.json`])
    .then((raw) => personalManifestSchema.safeParse(JSON.parse(raw)))
    .then((parsed) => (parsed.success ? parsed.data : {}))
    .catch(() => ({}));
  const background = await git(scratch, ["cat-file", "-e", `${commit}:${id}/server.ts`]).then(
    () => true,
    () => false,
  );
  return {
    asks: [
      ...(manifest.reads ?? []),
      ...(manifest.actions ?? []),
      ...(manifest.sql ?? []),
      ...(manifest.moves ? ["moves"] : []),
      ...(manifest.integrations ?? []).map((use) => use.integration),
      ...(manifest.storage ? ["storage"] : []),
    ],
    background,
  };
}

export type RestoreResult = {
  restored: string[];
  /** Panels the workspace already has, left exactly as they are. */
  kept: string[];
};

/**
 * Copies the picked panels of one install into the workspace in one app
 * commit. A panel the workspace already has stays as it is: a restore adds
 * and never overwrites. The network reads happen apart; `exclusive` runs only
 * the steps that write the workspace, where its other git writes run.
 */
export function restorePanels(
  dir: string,
  address: string,
  pick: { branch: string; panels: readonly string[]; confirmed?: boolean },
  workspace: {
    exists: (id: string) => Promise<boolean>;
    exclusive: <T>(write: () => Promise<T>) => Promise<T>;
  },
): Promise<RestoreResult> {
  return inScratch(async (scratch) => {
    if (!pick.branch.startsWith("installs/")) throw new BackupRefusal(m.backupNotInstall());
    await fetchInstalls(scratch, address, "whole", pick.branch);
    const install = (await readInstalls(scratch)).find((row) => row.branch === pick.branch);
    if (!install) throw new BackupRefusal(m.backupNoInstall());
    for (const id of pick.panels) {
      if (!install.panels.includes(id)) throw new BackupRefusal(m.backupNoPanel({ id }));
    }
    // A restored panel is served what its manifest asks for as soon as it lands, so that is asked first.
    if (!pick.confirmed) {
      const lines: string[] = [];
      for (const id of pick.panels) {
        const { asks, background } = await panelAsks(scratch, install.commit, id);
        const named = asks.length > 0 ? formatList(asks) : m.backupNothingAsked();
        lines.push(
          background
            ? m.backupPanelRuns({ id, asks: named })
            : m.backupPanelAsks({ id, asks: named }),
        );
      }
      throw new BackupRefusal(m.backupRestoreAsk({ panels: lines.join(" ") }), "grants");
    }
    return workspace.exclusive(async () => {
      const restored: string[] = [];
      const kept: string[] = [];
      for (const id of pick.panels) ((await workspace.exists(id)) ? kept : restored).push(id);
      if (restored.length === 0) return { restored, kept };
      await git(dir, ["fetch", "-q", "--no-tags", scratch, `refs/heads/${pick.branch}`]);
      await git(dir, ["checkout", "FETCH_HEAD", "--", ...restored]);
      await git(dir, [
        ...APP_GIT_IDENTITY,
        "commit",
        "-q",
        "-m",
        // i18n-exempt: a commit message in the workspace's git history, read by the agents
        `restore ${restored.join(", ")} from a backup`,
        // Only these panels: whatever else someone has staged stays staged.
        "--only",
        "--",
        ...restored,
      ]);
      return { restored, kept };
    });
  });
}
