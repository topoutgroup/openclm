import { useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import type { CustomerEntity, DateReminders, SignerReminders } from '@bytecrunch/contracts-domain';
import { api } from './api';
import { BusyMark } from './components';

const usualDays = [90, 60, 30, 14, 7, 1];
const roles = [['administrator', 'Administrators'], ['contract_manager', 'Contract managers']] as const;
const toggled = <T,>(list: T[], value: T) => list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
const key = (value: DateReminders) => JSON.stringify([[...value.daysBefore].sort((a, b) => b - a), [...value.roles].sort()]);

export function ReminderSettings({ entity, canManage, onSaved, onError }: { entity: CustomerEntity; canManage: boolean; onSaved: (entity: CustomerEntity) => void; onError: (message: string | undefined) => void }) {
  const [draft, setDraft] = useState(entity.dateReminders);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const change = (values: Partial<DateReminders>) => { setSaved(false); setDraft((current) => ({ ...current, ...values })); };
  // Other values can be set through the API, and stay visible here.
  const days = [...new Set([...usualDays, ...entity.dateReminders.daysBefore])].sort((a, b) => b - a);
  const save = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); onError(undefined);
    try { const updated = await api.updateDateReminders(draft); setDraft(updated.dateReminders); setSaved(true); onSaved(updated); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not save the reminders.'); }
    finally { setBusy(false); }
  };
  return <form className="settings-form" onSubmit={(event) => void save(event)}>
    <span className="bc-eyebrow bc-text-orange">// REMINDERS</span>
    <h2>Expiry and renewal reminders</h2>
    <p>Sent by email and shown under notifications before a signed contract expires or renews, including contracts signed elsewhere. Only contracts with a date get one. The other party never does.</p>
    <fieldset disabled={!canManage || busy}>
      <fieldset className="webhook-events"><legend>Send a reminder</legend>{days.map((value) => <label key={value}><input type="checkbox" checked={draft.daysBefore.includes(value)} onChange={() => change({ daysBefore: toggled(draft.daysBefore, value) })} /><span>{value === 1 ? '1 day before' : `${value} days before`}</span></label>)}</fieldset>
      <fieldset className="webhook-events"><legend>Send it to</legend>{roles.map(([value, label]) => <label key={value}><input type="checkbox" checked={draft.roles.includes(value)} onChange={() => change({ roles: toggled(draft.roles, value) })} /><span>{label}</span></label>)}</fieldset>
    </fieldset>
    {!draft.daysBefore.length ? <p>No reminders are sent.</p> : !draft.roles.length && <p>Choose who gets the reminders.</p>}
    {canManage ? <footer>
      <button className="button button-accent" disabled={busy || !draft.roles.length || draft.daysBefore.length > 6 || key(draft) === key(entity.dateReminders)}>{busy ? <><BusyMark /> Saving…</> : <><Save /> Save reminders</>}</button>
      <span role="status">{saved ? 'Reminders saved.' : draft.daysBefore.length > 6 ? 'Choose up to six.' : ''}</span>
    </footer> : <p>Only a company administrator can change this.</p>}
  </form>;
}

const usualDaysAfter = [1, 3, 7, 14, 21, 30];
export function SignerReminderSettings({ entity, canManage, onSaved, onError }: { entity: CustomerEntity; canManage: boolean; onSaved: (entity: CustomerEntity) => void; onError: (message: string | undefined) => void }) {
  const [draft, setDraft] = useState<SignerReminders>(entity.signerReminders);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const chosen = draft.daysAfter; const current = entity.signerReminders.daysAfter;
  const days = [...new Set([...usualDaysAfter, ...current])].sort((a, b) => a - b);
  const save = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); onError(undefined);
    try { const updated = await api.updateSignerReminders(draft); setDraft(updated.signerReminders); setSaved(true); onSaved(updated); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not save the reminders.'); }
    finally { setBusy(false); }
  };
  return <form className="settings-form" onSubmit={(event) => void save(event)}>
    <h2>Signature reminders</h2>
    <p>Emailed to everyone who still has to sign, on both sides, counted from the day signatures were requested. They stop as soon as the person signs.</p>
    <fieldset disabled={!canManage || busy}>
      <fieldset className="webhook-events"><legend>Remind signers</legend>{days.map((value) => <label key={value}><input type="checkbox" checked={chosen.includes(value)} onChange={() => { setSaved(false); setDraft({ daysAfter: toggled(chosen, value) }); }} /><span>{value === 1 ? 'After 1 day' : `After ${value} days`}</span></label>)}</fieldset>
    </fieldset>
    {!chosen.length && <p>No reminders are sent.</p>}
    {canManage ? <footer>
      <button className="button button-accent" disabled={busy || chosen.length > 6 || [...chosen].sort((a, b) => a - b).join() === current.join()}>{busy ? <><BusyMark /> Saving…</> : <><Save /> Save signature reminders</>}</button>
      <span role="status">{saved ? 'Reminders saved.' : chosen.length > 6 ? 'Choose up to six.' : ''}</span>
    </footer> : <p>Only a company administrator can change this.</p>}
  </form>;
}
