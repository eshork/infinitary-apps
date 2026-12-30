import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** What this computer keeps of its backup: where it goes, which install it is, how the last push went. */
export type BackupRecord = {
  repository: { address: string; id: string; name: string; private: boolean | null };
  /** This install's id in its branch (`newInstallId`). */
  install: string;
  /** The workspace's first commit: another one means the workspace was made anew. */
  base: string;
  /** Stands in for the hardware id where the computer gives none. */
  machineSalt?: string;
  lastPush?: { at: number; commit: string; branch: string };
  failure?: { at: number; text: string };
};

function isRecord(value: unknown): value is BackupRecord {
  const v = value as Partial<BackupRecord> | null;
  const r = v?.repository;
  return (
    typeof v === "object" &&
    v !== null &&
    typeof r?.address === "string" &&
    typeof r.id === "string" &&
    typeof r.name === "string" &&
    typeof v.install === "string" &&
    typeof v.base === "string"
  );
}

/**
 * The one file the backup keeps, in the data folder and apart from the
 * workspace so a backup commits nothing of its own. It stays with this
 * computer: a home move does not carry it, so a moved first mate asks again
 * before its panels go anywhere.
 */
export class BackupRecordFile {
  constructor(private readonly path: string) {}

  read(): BackupRecord | null {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  attached(): boolean {
    return this.read() !== null;
  }

  write(record: BackupRecord): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const next = `${this.path}.next`;
    writeFileSync(next, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    renameSync(next, this.path);
  }
}
