import type { BackupAnswer, BackupInstalls, BackupRepositories, BackupView } from "@shared/backup";
import { formatDateTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "../design";
import { SECTION_GAP, SectionLabel, SettingError, SettingRow } from "./settingRows";

type Installs = BackupInstalls["installs"];

/** How often an open row asks again, so a push that ends or stops shows without reopening Settings. */
const VIEW_POLL_MS = 3_000;

const asText = (caught: unknown) => (caught instanceof Error ? caught.message : String(caught));

/** One install's panels as a single Tab stop: the arrows move between them and Space ticks one. */
function PanelPicks({
  panels,
  picked,
  onToggle,
}: {
  panels: readonly string[];
  picked: readonly string[];
  onToggle: (panel: string) => void;
}) {
  const [active, setActive] = useState(0);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const move = (to: number) => {
    const next = Math.max(0, Math.min(panels.length - 1, to));
    setActive(next);
    boxes.current[next]?.focus();
  };
  return (
    <fieldset
      style={{ display: "grid", gap: "var(--space-1)", border: "none", margin: 0, padding: 0 }}
    >
      {panels.map((panel, index) => (
        <label key={panel} style={{ display: "flex", gap: "var(--space-2)" }}>
          <input
            ref={(node) => {
              boxes.current[index] = node;
            }}
            type="checkbox"
            tabIndex={index === active ? 0 : -1}
            checked={picked.includes(panel)}
            onChange={() => onToggle(panel)}
            onFocus={() => setActive(index)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                event.preventDefault();
                move(index + 1);
              } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                event.preventDefault();
                move(index - 1);
              }
            }}
          />
          {panel}
        </label>
      ))}
    </fieldset>
  );
}

/** The installs a repository holds, each with its panels to pick, and the Restore that copies them back. */
export function BackupRestore({ repository }: { repository?: string | undefined }) {
  const [installs, setInstalls] = useState<Installs | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [answer, setAnswer] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const find = async () => {
    setBusy(true);
    try {
      const found = await window.infinitary.backup.installs(repository);
      setInstalls(found.installs);
      setAnswer(
        found.ok && found.installs.length > 0
          ? null
          : { ok: false, text: found.text || m.settingsBackupNoInstalls() },
      );
    } catch (caught) {
      setAnswer({ ok: false, text: asText(caught) });
    } finally {
      setBusy(false);
    }
  };

  const restore = async (branch: string) => {
    const panels = picked[branch] ?? [];
    if (panels.length === 0) return;
    setBusy(true);
    try {
      setAnswer(
        await window.infinitary.backup.restore({
          ...(repository ? { repository } : {}),
          branch,
          panels,
        }),
      );
    } catch (caught) {
      setAnswer({ ok: false, text: asText(caught) });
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
      <div>
        <Button
          variant="secondary"
          size="sm"
          pending={busy}
          pendingLabel={m.settingsBackupFinding()}
          onClick={() => void find()}
        >
          {m.settingsBackupFind()}
        </Button>
      </div>
      {installs && installs.length > 0 && <p>{m.settingsBackupRestoreLead()}</p>}
      {installs?.map((install) => {
        const words = install.development ? m.settingsBackupInstallDev : m.settingsBackupInstall;
        return (
          <fieldset
            key={install.branch}
            data-backup-install={install.branch}
            style={{
              border: "none",
              margin: 0,
              padding: 0,
              display: "grid",
              gap: "var(--space-2)",
            }}
          >
            <legend style={{ padding: 0 }}>
              {words({ computer: install.computer, when: formatDateTime(install.at) })}
            </legend>
            <PanelPicks
              panels={install.panels}
              picked={picked[install.branch] ?? []}
              onToggle={(panel) => toggle(install.branch, panel)}
            />
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={(picked[install.branch] ?? []).length === 0}
                pending={busy}
                pendingLabel={m.settingsBackupRestoring()}
                onClick={() => void restore(install.branch)}
              >
                {m.settingsBackupRestoreGo()}
              </Button>
            </div>
          </fieldset>
        );
      })}
      <Said answer={answer} surface="backup-restore" />
    </div>
  );
}

/** An answer in the row: plain words when it went through, the row's error line when it did not. */
function Said({
  answer,
  surface,
}: {
  answer: { ok: boolean; text: string } | null;
  surface: string;
}) {
  if (answer?.ok) return <p role="status">{answer.text}</p>;
  return <SettingError error={answer?.text ?? null} surface={surface} />;
}

/** Settings, Panels' Backup (docs/personal-panels.md, "Backing up your panels"). */
export function BackupGroup() {
  const [view, setView] = useState<BackupView | null>(null);
  const [value, setValue] = useState("");
  const [answer, setAnswer] = useState<BackupAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [restoringAsked, setRestoring] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [mine, setMine] = useState<BackupRepositories["repositories"]>([]);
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
    const poll = setInterval(() => void read(), VIEW_POLL_MS);
    return () => clearInterval(poll);
  }, [read]);

  const run = async (ask: () => Promise<BackupAnswer>, quietWhenDone = false) => {
    setBusy(true);
    try {
      const done = await ask();
      // After an attach the row's title says where the panels go, so only a refusal is added to it.
      setAnswer(done.ok && quietWhenDone ? null : done);
    } catch (caught) {
      setAnswer({ ok: false, text: asText(caught) });
    } finally {
      setBusy(false);
      await read();
    }
  };

  // An answer belongs to the state it answered: a later stop or a moved repository leaves it behind.
  const state = `${view?.repository?.name ?? ""}|${view?.failure ?? ""}`;
  const answeredAt = useRef(state);
  useEffect(() => {
    if (answeredAt.current !== state) setAnswer(null);
    answeredAt.current = state;
  }, [state]);

  const signedIn = view?.signedIn === true;
  // The list is drawn only where its button is, so a Stop or a sign-out cannot leave it open with no way to close it.
  const restoring = restoringAsked && (view?.repository != null || signedIn);
  const picking = view !== null && (!view.repository || choosing);
  useEffect(() => {
    if (!picking || !signedIn) return;
    let live = true;
    window.infinitary.backup
      .repositories()
      .then((listed) => live && setMine(listed.repositories))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [picking, signedIn]);

  if (!view) return null;
  const attach = (allowPublic?: boolean) =>
    run(async () => {
      const done = await window.infinitary.backup.attach({
        how: "repository",
        value,
        ...(allowPublic ? { allowPublic } : {}),
      });
      if (done.ok) setChoosing(false);
      return done;
    }, true);
  const showForm = !view.repository || choosing;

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
            : m.settingsBackupRepository()
        }
        description={view.repository ? status : m.settingsBackupLead()}
        below={
          !showForm ? (
            restoring && <BackupRestore />
          ) : (
            <div style={{ display: "grid", gap: "var(--space-2)" }}>
              {mine.length > 0 && (
                <select
                  aria-label={m.settingsBackupPick()}
                  value={mine.some((each) => each.fullName === value) ? value : ""}
                  onChange={(event) => setValue(event.currentTarget.value)}
                >
                  <option value="">{m.settingsBackupPick()}</option>
                  {mine.map((each) => (
                    <option key={each.fullName} value={each.fullName}>
                      {each.fullName}
                    </option>
                  ))}
                </select>
              )}
              <label htmlFor={field}>{m.settingsBackupRepositoryHint()}</label>
              <Input
                mono
                id={field}
                value={value}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setValue(event.target.value)}
              />
              {!view.signedIn && <p>{m.settingsBackupSignInFirst()}</p>}
              {answer?.asks === "public" && (
                <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
                  <p role="status">{answer.text}</p>
                  <Button variant="danger" size="sm" onClick={() => void attach(true)}>
                    {m.settingsBackupAttachAnyway()}
                  </Button>
                </div>
              )}
              {restoring && <BackupRestore repository={value.trim() || undefined} />}
            </div>
          )
        }
        control={
          <div style={{ display: "flex", gap: "var(--space-2)" }}>
            {!showForm ? (
              <>
                {view.failure && (
                  <Button
                    variant="secondary"
                    size="sm"
                    pending={busy}
                    onClick={() => void run(() => window.infinitary.backup.retry())}
                  >
                    {m.settingsBackupTryAgain()}
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={() => setChoosing(true)}>
                  {m.settingsBackupChoose()}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  pending={busy}
                  onClick={() => void run(() => window.infinitary.backup.stop())}
                >
                  {m.settingsBackupStop()}
                </Button>
              </>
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
                {view.repository && (
                  <Button variant="ghost" size="sm" onClick={() => setChoosing(false)}>
                    {m.dialogCancel()}
                  </Button>
                )}
                {view.signedIn && (
                  <Button
                    variant="secondary"
                    size="sm"
                    pending={busy}
                    pendingLabel={m.settingsBackupCreating()}
                    onClick={() =>
                      void run(async () => {
                        const done = await window.infinitary.backup.attach({ how: "create" });
                        if (done.ok) setChoosing(false);
                        return done;
                      }, true)
                    }
                  >
                    {m.settingsBackupCreate()}
                  </Button>
                )}
              </>
            )}
            {(view.repository || view.signedIn) && (
              <Button variant="ghost" size="sm" onClick={() => setRestoring((now) => !now)}>
                {m.settingsBackupRestore()}
              </Button>
            )}
          </div>
        }
      />
      {answer && answer.asks !== "public" && <Said answer={answer} surface="backup" />}
    </section>
  );
}
