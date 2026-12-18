"use client";

import { ArrowLeft } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { usePlanner } from "@/components/PlannerProvider";
import { compareWithBackup } from "@/lib/backupPlan";
import type { BackupEntry } from "@/lib/firebase";
import type { PlannerDocument } from "@/lib/plannerDocument";

const shownTitles = 10;

export function BackupsPanel({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const planner = usePlanner();
  const [entries, setEntries] = useState<BackupEntry[] | null>(null);
  const [selected, setSelected] = useState<{ id: string; list: PlannerDocument } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    planner.listBackups().then(
      (list) => { if (active) setEntries(list); },
      (error: unknown) => { if (active) setMessage(problem(error, "Couldn’t load the copies.")); },
    );
    return () => { active = false; };
  }, [planner.listBackups]); // eslint-disable-line react-hooks/exhaustive-deps

  const comparison = useMemo(
    () => {
      if (!selected) return null;
      try {
        return compareWithBackup(planner.exportDocument(), selected.list);
      } catch {
        return null; // the list itself is not loaded yet
      }
    },
    [planner, selected],
  );

  async function choose(id: string) {
    setBusy(true);
    setMessage("");
    try {
      setSelected({ id, list: await planner.readBackup(id) });
    } catch (error) {
      setMessage(problem(error, "Couldn’t open this copy."));
    } finally {
      setBusy(false);
    }
  }

  async function restore() {
    if (!selected) return;
    if (!window.confirm(`Replace your list with the copy of ${label(selected.id)}? The list as it is now will be kept as a copy first.`)) return;
    setBusy(true);
    setMessage("");
    try {
      await planner.restoreBackup(selected.list);
      onDone();
    } catch (error) {
      setMessage(problem(error, "Couldn’t restore this copy."));
      setBusy(false);
    }
  }

  return (
    <>
      <div className="accountHead">
        <button type="button" className="footerButton" onClick={onBack} aria-label="Back"><ArrowLeft size={16} /></button>
        <h2>Backups</h2>
        <span />
      </div>
      <p className="authNote">A copy is made once a day when the app is opened, and the last 14 are kept.</p>
      {entries === null && !message && <p>Loading…</p>}
      {entries?.length === 0 && <p>No copies yet. The first one is made the next time the app opens.</p>}
      {entries && entries.length > 0 && (
        <div className="backupList">
          {entries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={selected?.id === entry.id ? "active" : ""}
              disabled={busy}
              onClick={() => void choose(entry.id)}
            >
              <span>{label(entry.id)}</span>
              <small>{entry.tasks} tasks · {entry.people} cards</small>
            </button>
          ))}
        </div>
      )}
      {selected && comparison && (
        <div className="backupFacts">
          <div>Compared with your list now:</div>
          <ul>
            <li>{comparison.reopened.length} done there but open now</li>
            <li>{comparison.missingNow} there but deleted now</li>
            <li>{comparison.addedSince} added since</li>
          </ul>
          {comparison.reopened.length > 0 && (
            <>
              <div>Done there, open now:</div>
              <ul className="demoText">
                {comparison.reopened.slice(0, shownTitles).map((title, index) => <li key={index}>{title}</li>)}
                {comparison.reopened.length > shownTitles && <li>and {comparison.reopened.length - shownTitles} more</li>}
              </ul>
            </>
          )}
        </div>
      )}
      {message && <p className="authError" role="alert">{message}</p>}
      {selected && <button type="button" className="primary" disabled={busy} onClick={() => void restore()}>Restore this copy</button>}
    </>
  );
}

function label(id: string): string {
  const [date, ...rest] = id.split("-").length > 3 ? [id.slice(0, 10), id.slice(11)] : [id];
  const text = new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  return rest.length && rest[0] === "before-restore" ? `${text}, before restore` : text;
}

function problem(error: unknown, fallback: string): string {
  const code = (error as { code?: string } | null)?.code ?? "";
  if (code === "permission-denied") return "The storage refused access to the copies. The Firestore rules need an update.";
  if (code === "unavailable") return "No connection. Check the internet and try again.";
  return error instanceof Error ? error.message : fallback;
}
