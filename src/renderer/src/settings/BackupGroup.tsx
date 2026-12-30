import type { BackupAnswer, BackupInstalls, BackupView } from "@shared/backup";
import { formatDateTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useCallback, useEffect, useId, useState } from "react";
import { Button, Input } from "../design";
import { SECTION_GAP, SectionLabel, SettingError, SettingRow } from "./settingRows";

type Installs = BackupInstalls["installs"];

/** The installs a repository holds, each with its panels to pick, and the Restore that copies them back. */
export function BackupRestore({
  repository,
  onDone,
}: {
  repository?: string | undefined;
  onDone?: (answer: BackupAnswer) => void;
}) {
  const [installs, setInstalls] = useState<Installs | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const find = async () => {
    setBusy(true);
    try {
      const found = await window.infinitary.backup.installs(repository);
      setInstalls(found.installs);
      setText(
        found.ok && found.installs.length > 0 ? null : found.text || m.settingsBackupNoInstalls(),
      );
    } catch (caught) {
      setText(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const restore = async (branch: string) => {
    const panels = picked[branch] ?? [];
    if (panels.length === 0) return;
    setBusy(true);
    try {
      const answer = await window.infinitary.backup.restore({
        ...(repository ? { repository } : {}),
        branch,
        panels,
      });
      setText(answer.text);
      onDone?.(answer);
    } catch (caught) {
      setText(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (branch: string, panel: string) =>
    setPicked((now) => {
      const held = now[branch] ?? [];
      return {
        ...now,
        [branch]: held.includes(panel) ? held.filter((id) => id !== panel) : [...held, panel],
      };
    });

  return (
    <div data-backup-restore="" style={{ display: "grid", gap: "var(--space-3)" }}>
      <Button
        variant="secondary"
        size="sm"
        pending={busy}
        pendingLabel={m.settingsBackupFinding()}
        onClick={() => void find()}
      >
        {m.settingsBackupFind()}
      </Button>
      {installs && installs.length > 0 && <p>{m.settingsBackupRestoreLead()}</p>}
      {installs?.map((install) => (
        <fieldset key={install.branch} data-backup-install={install.branch}>
          <legend>
            {m.settingsBackupInstall({
              branch: install.branch,
              when: formatDateTime(install.at),
            })}
          </legend>
          {install.panels.map((panel) => (
            <label key={panel} style={{ display: "flex", gap: "var(--space-2)" }}>
              <input
                type="checkbox"
                checked={(picked[install.branch] ?? []).includes(panel)}
                onChange={() => toggle(install.branch, panel)}
              />
              {panel}
            </label>
          ))}
          <Button
            variant="primary"
            size="sm"
            disabled={(picked[install.branch] ?? []).length === 0}
            pending={busy}
            pendingLabel={m.settingsBackupRestoring()}
            onClick={() => void restore(install.branch)}
          >
            {m.settingsBackupRestoreGo()}
          </Button>
        </fieldset>
      ))}
      <SettingError error={text} surface="backup-restore" />
    </div>
  );
}

/** Settings, Panels' Backup (docs/personal-panels.md, "Backing up your panels"). */
export function BackupGroup() {
  const [view, setView] = useState<BackupView | null>(null);
  const [value, setValue] = useState("");
  const [answer, setAnswer] = useState<BackupAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const field = useId();
  const read = useCallback(
    () =>
      window.infinitary.backup
        .view()
        .then(setView)
        .catch(() => {}),
    [],
  );
  useEffect(() => {
    void read();
  }, [read]);

  const run = async (ask: () => Promise<BackupAnswer>) => {
    setBusy(true);
    try {
      setAnswer(await ask());
    } catch (caught) {
      setAnswer({ ok: false, text: caught instanceof Error ? caught.message : String(caught) });
    } finally {
      setBusy(false);
      await read();
    }
  };

  if (!view) return null;
  const attach = (allowPublic?: boolean) =>
    run(() =>
      window.infinitary.backup.attach({
        how: "repository",
        value,
        ...(allowPublic ? { allowPublic } : {}),
      }),
    );

  const status = view.failure
    ? m.settingsBackupStopped({ reason: view.failure })
    : view.working
      ? m.settingsBackupWorking()
      : view.lastBackup
        ? m.settingsBackupLast({ when: formatDateTime(view.lastBackup.at) })
        : m.settingsBackupNever();

  return (
    <section
      data-panels-backup=""
      aria-label={m.settingsBackupTitle()}
      style={{ marginTop: SECTION_GAP }}
    >
      <SectionLabel>{m.settingsBackupTitle()}</SectionLabel>
      <SettingRow
        id="panels-backup"
        title={
          view.repository
            ? m.settingsBackupAttachedTo({ name: view.repository.name })
            : m.settingsBackupTitle()
        }
        description={view.repository ? status : m.settingsBackupLead()}
        below={
          view.repository ? (
            restoring && <BackupRestore />
          ) : (
            <div style={{ display: "grid", gap: "var(--space-2)" }}>
              <label htmlFor={field}>
                {m.settingsBackupRepository()}
                <Input
                  id={field}
                  mono
                  value={value}
                  placeholder={m.settingsBackupRepositoryHint()}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setValue(event.target.value)}
                />
              </label>
              {!view.signedIn && <p>{m.settingsBackupSignInFirst()}</p>}
              {answer?.asks === "public" && (
                <Button variant="danger" size="sm" onClick={() => void attach(true)}>
                  {m.settingsBackupAttachAnyway()}
                </Button>
              )}
              {restoring && <BackupRestore repository={value.trim() || undefined} />}
            </div>
          )
        }
        control={
          <div style={{ display: "flex", gap: "var(--space-2)" }}>
            {view.repository ? (
              view.failure && (
                <Button
                  variant="secondary"
                  size="sm"
                  pending={busy}
                  onClick={() => void run(() => window.infinitary.backup.retry())}
                >
                  {m.settingsBackupTryAgain()}
                </Button>
              )
            ) : (
              <>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={value.trim() === ""}
                  pending={busy}
                  onClick={() => void attach()}
                >
                  {m.settingsBackupAttach()}
                </Button>
                {view.signedIn && (
                  <Button
                    variant="secondary"
                    size="sm"
                    pending={busy}
                    pendingLabel={m.settingsBackupCreating()}
                    onClick={() =>
                      void run(() => window.infinitary.backup.attach({ how: "create" }))
                    }
                  >
                    {m.settingsBackupCreate()}
                  </Button>
                )}
              </>
            )}
            <Button variant="ghost" size="sm" onClick={() => setRestoring((now) => !now)}>
              {m.settingsBackupRestore()}
            </Button>
          </div>
        }
      />
      <SettingError
        error={
          answer && !answer.ok && answer.asks !== "public"
            ? answer.text
            : answer?.asks
              ? answer.text
              : null
        }
        surface="backup"
      />
    </section>
  );
}
