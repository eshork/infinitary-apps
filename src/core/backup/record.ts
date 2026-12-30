import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
 * before its panels go anywhere. Read once at start; the copy in memory is
 * the truth and each write reaches the file in order behind it.
 */
export class BackupRecordFile {
  private held: BackupRecord | null;
  private saving: Promise<void> = Promise.resolve();

  private constructor(
    private readonly path: string,
    held: BackupRecord | null,
  ) {
    this.held = held;
  }

  static async open(path: string): Promise<BackupRecordFile> {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
      return new BackupRecordFile(path, isRecord(parsed) ? parsed : null);
    } catch {
      return new BackupRecordFile(path, null);
    }
  }

  read(): BackupRecord | null {
    return this.held;
  }

  attached(): boolean {
    return this.held !== null;
  }

  write(record: BackupRecord): void {
    this.held = record;
    const text = `${JSON.stringify(record, null, 2)}\n`;
    this.saving = this.saving
      .then(async () => {
        await mkdir(dirname(this.path), { recursive: true });
        const next = `${this.path}.next`;
        await writeFile(next, text, "utf8");
        await rename(next, this.path);
      })
      .catch(() => {});
  }

  /** Resolves once every write so far is in the file. */
  flush(): Promise<void> {
    return this.saving;
  }
}
