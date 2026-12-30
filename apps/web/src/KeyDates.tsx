import { useState, type FormEvent } from "react";
import { X } from "lucide-react";
import type { Agreement, ExternalContract, KeyDates } from "@bytecrunch/contracts-domain";
import { BusyMark, Dialog, IconButton } from "./components";

/** Calendar dates have no time zone, so they are read and shown as they were typed. */
export const showDate = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
export const isoDay = (offset = 0) => {
  const day = new Date();
  day.setDate(day.getDate() + offset);
  return [day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0")].join("-");
};

export type KeyDate = { kind: "expires" | "renews"; date: string };
export const keyDatesOf = (dates: KeyDates | null): KeyDate[] => [
  ...(dates?.renewsOn ? [{ kind: "renews" as const, date: dates.renewsOn }] : []),
  ...(dates?.expiresOn ? [{ kind: "expires" as const, date: dates.expiresOn }] : []),
].sort((a, b) => a.date.localeCompare(b.date));
export const keyDateLabel = ({ kind, date }: KeyDate) =>
  `${date < isoDay() ? (kind === "expires" ? "Expired" : "Renewal was") : kind === "expires" ? "Expires" : "Renews"} ${showDate(date)}`;

/** The next date still to come, or the last one that passed. */
export function KeyDateCell({ dates }: { dates: KeyDates | null }) {
  const all = keyDatesOf(dates);
  const shown = all.find((item) => item.date >= isoDay()) ?? all.at(-1);
  return <>{shown ? keyDateLabel(shown) : "—"}</>;
}

const SOON_DAYS = 90;
export function UpcomingDates({ agreements, contracts, onOpenAgreement, onOpenContract }: {
  agreements: Agreement[]; contracts: ExternalContract[]; onOpenAgreement: (agreement: Agreement) => void; onOpenContract: (contract: ExternalContract) => void;
}) {
  const from = isoDay(); const until = isoDay(SOON_DAYS);
  const items = [
    ...agreements.filter((item) => item.status === "executed").flatMap((item) => keyDatesOf(item.keyDates).map((date) => ({ ...date, id: item.id, title: item.title, open: () => onOpenAgreement(item) }))),
    ...contracts.flatMap((item) => keyDatesOf(item).map((date) => ({ ...date, id: item.id, title: item.title, open: () => onOpenContract(item) }))),
  ].filter((item) => item.date >= from && item.date <= until).sort((a, b) => a.date.localeCompare(b.date));
  if (!items.length) return null;
  return (
    <section className="section-block">
      <div className="section-title"><div><span className="bc-eyebrow bc-text-orange">// NEXT {SOON_DAYS} DAYS</span><h2>Expiring and renewing</h2></div></div>
      <div className="upcoming-dates">
        {items.map((item) => <button key={`${item.id}-${item.kind}`} onClick={item.open}><strong>{item.title}</strong><span>{keyDateLabel(item)}</span></button>)}
      </div>
    </section>
  );
}

export function KeyDateInputs({ value, onChange }: { value: KeyDates; onChange: (value: KeyDates) => void }) {
  return (
    <div className="form-split">
      <label>Expires on<input type="date" value={value.expiresOn ?? ""} onChange={(event) => onChange({ ...value, expiresOn: event.target.value || null })} /><small>Optional</small></label>
      <label>Renews on<input type="date" value={value.renewsOn ?? ""} onChange={(event) => onChange({ ...value, renewsOn: event.target.value || null })} /><small>Optional</small></label>
    </div>
  );
}

export function KeyDatesPanel({ dates, canEdit, onSave }: { dates: KeyDates | null; canEdit: boolean; onSave: (dates: KeyDates) => Promise<unknown> }) {
  const [draft, setDraft] = useState<KeyDates>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const items = keyDatesOf(dates);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true); setError(undefined);
    try { await onSave(draft); setDraft(undefined); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the dates."); }
    finally { setBusy(false); }
  }
  return (
    <div className="key-dates">
      <span className="bc-eyebrow">// KEY DATES</span>
      {items.length ? items.map((item) => <p key={item.kind}>{keyDateLabel(item)}</p>) : <p>No expiry or renewal date.</p>}
      {canEdit && <button className="button button-secondary button-small" onClick={() => { setError(undefined); setDraft(dates ?? { expiresOn: null, renewsOn: null }); }}>{items.length ? "Edit dates" : "Add dates"}</button>}
      {draft && (
        <Dialog labelledBy="key-dates-heading" onClose={() => setDraft(undefined)} busy={busy}>
          <header><div><span className="bc-eyebrow bc-text-blue">// KEY DATES</span><h2 id="key-dates-heading">Expiry and renewal</h2></div><IconButton label="Close dates form" disabled={busy} onClick={() => setDraft(undefined)}><X /></IconButton></header>
          <form onSubmit={(event) => void save(event)}>
            <KeyDateInputs value={draft} onChange={setDraft} />
            <small>Only your company sees these dates. They don’t change the signed document.</small>
            {error && <div className="inline-error" role="alert">{error}</div>}
            <footer><button type="button" className="button button-secondary" disabled={busy} onClick={() => setDraft(undefined)}>Cancel</button><button className="button button-accent" disabled={busy}>{busy ? <><BusyMark /> Saving…</> : "Save dates"}</button></footer>
          </form>
        </Dialog>
      )}
    </div>
  );
}
