import * as m from "@shared/i18n/messages.generated";
import { BackupRefusal, BackupWaiting } from "./repository";

/**
 * What a failed backup tells the person, in a catalog sentence, and whether
 * the backup stops for it. Git's own line is for the log: it can name the
 * command and its scratch folder.
 *
 * A refusal (the branch moved, no rights, no repository, a question) stops
 * the backup until the captain acts. A lost connection, a time-out or a
 * failure git does not explain keeps the reason in view and tries again.
 */
export function classifyFailure(caught: unknown): { text: string; stops: boolean } {
  if (caught instanceof BackupWaiting) return { text: caught.message, stops: false };
  if (caught instanceof BackupRefusal) return { text: caught.message, stops: true };
  const failure = caught as { stderr?: string; message?: string };
  const text = `${failure.stderr ?? ""}\n${failure.message ?? String(caught)}`;
  if (/non-fast-forward|fetch first|\[rejected\]|stale info/i.test(text))
    return { text: m.backupMoved(), stops: true };
  if (/timed? ?out|timeout|SIGTERM|killed/i.test(text))
    return { text: m.backupTimedOut(), stops: false };
  if (
    /not found|does not exist|does not appear to be a git repository|not a git repository/i.test(
      text,
    )
  )
    return { text: m.backupMissing(), stops: true };
  if (
    /403|permission denied|denied to|authentication failed|could not read username|publickey|protected branch|remote rejected/i.test(
      text,
    )
  )
    return { text: m.backupNoRights(), stops: true };
  return { text: m.backupFailed(), stops: false };
}

export function backupFailure(caught: unknown): string {
  return classifyFailure(caught).text;
}
