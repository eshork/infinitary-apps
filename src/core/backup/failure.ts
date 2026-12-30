import * as m from "@shared/i18n/messages.generated";
import { BackupRefusal } from "./repository";

/**
 * What a stopped backup tells the person, in a catalog sentence. Git's own
 * line is for the log: it can name the command and its scratch folder.
 */
export function backupFailure(caught: unknown): string {
  if (caught instanceof BackupRefusal) return caught.message;
  const failure = caught as { stderr?: string; message?: string };
  const text = `${failure.stderr ?? ""}\n${failure.message ?? String(caught)}`;
  if (/non-fast-forward|fetch first|\[rejected\]|stale info/i.test(text)) return m.backupMoved();
  if (/timed? ?out|timeout|SIGTERM|killed/i.test(text)) return m.backupTimedOut();
  if (/not found|does not exist|not a git repository/i.test(text)) return m.backupMissing();
  if (
    /403|permission denied|denied to|authentication failed|could not read username|publickey|protected branch|remote rejected/i.test(
      text,
    )
  )
    return m.backupNoRights();
  return m.backupFailed();
}
