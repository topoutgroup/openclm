import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import type { CompanyPositions } from '@bytecrunch/contracts-domain';
import { api } from './api';
import { BusyMark } from './components';

/** Topics worth a decision, each with a question. The company writes the answers; nothing here is a recommended position. */
const suggestedTopics: ReadonlyArray<readonly [topic: string, question: string]> = [
  ['Liability cap', 'What is the most you accept to owe, and what is outside that limit?'],
  ['Payment terms', 'How many days to pay, and what happens when payment is late?'],
  ['Termination', 'Who can end the contract, for what reasons, and with how much notice?'],
  ['Term and renewal', 'How long does it run, and may it renew by itself?'],
  ['Confidentiality', 'One-way or mutual, and for how many years?'],
  ['Intellectual property', 'Who owns the work, and from when?'],
  ['Indemnity', 'What do you cover for the other side, and what must they cover for you?'],
  ['Warranties', 'What do you promise about your work, and for how long?'],
  ['Insurance', 'Which policies and limits do you really have?'],
  ['Exclusivity and non-compete', 'Do you accept limits on who else you work with?'],
  ['Data protection', 'What do you require when personal data is involved?'],
  ['Governing law and disputes', 'Which law, and which court or arbitration?'],
];

interface Row { id: number; topic: string; standard: string; fallback: string; never: string }
let nextId = 0;
const newRow = (topic = ''): Row => ({ id: nextId++, topic, standard: '', fallback: '', never: '' });
const rowsOf = (saved: CompanyPositions): Row[] => saved.positions.map((item) => ({ id: nextId++, topic: item.topic, standard: item.standard, fallback: item.fallback ?? '', never: item.never ?? '' }));
const inputOf = (rows: Row[]) => rows.map((row) => ({ topic: row.topic.trim(), standard: row.standard.trim(), fallback: row.fallback.trim() || null, never: row.never.trim() || null }));
const sameTopic = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function PositionSettings({ canManage, onError }: { canManage: boolean; onError: (message: string | undefined) => void }) {
  const [stored, setStored] = useState<CompanyPositions>();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const [added, setAdded] = useState<number>();
  useEffect(() => {
    let current = true;
    api.companyPositions().then((result) => { if (current) { setStored(result); setRows(rowsOf(result)); } }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);

  const edit = (update: (current: Row[]) => Row[]) => { setSaved(false); setRows(update); };
  const change = (id: number, values: Partial<Row>) => edit((current) => current.map((row) => row.id === id ? { ...row, ...values } : row));
  const add = (topic?: string) => { const row = newRow(topic); setAdded(row.id); edit((current) => [...current, row]); };
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!stored) return;
    setBusy(true); onError(undefined);
    try { const result = await api.saveCompanyPositions({ positions: inputOf(rows), updatedAt: stored.updatedAt }); setStored(result); setRows(rowsOf(result)); setSaved(true); }
    catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not save the positions.'); }
    finally { setBusy(false); }
  };

  const changed = !!stored && JSON.stringify(inputOf(rows)) !== JSON.stringify(stored.positions);
  const twice = rows.find((row, index) => row.topic.trim() && rows.findIndex((other) => sameTopic(other.topic, row.topic)) !== index);
  const unused = suggestedTopics.filter(([topic]) => !rows.some((row) => sameTopic(row.topic, topic)));
  return <form className="settings-form" onSubmit={(event) => void save(event)}>
    <span className="bc-eyebrow bc-text-orange">// POSITIONS</span>
    <h2>Standard positions</h2>
    <p>What your company wants in its contracts. An AI assistant connected to this workspace reads this before it drafts, reviews or negotiates for you. Everyone in your company can see it. The other party cannot.</p>
    {failed && <p role="alert">The positions could not be loaded. Reload the page to try again.</p>}
    {!stored && !failed && <p><BusyMark /> Loading…</p>}
    {stored && <>
      {!rows.length && <p>{canManage ? 'No positions yet. Start with the topics you argue about most.' : 'No positions have been set.'}</p>}
      <fieldset disabled={!canManage || busy}>
        {rows.map((row, index) => <section key={row.id} className="position-card" aria-label={row.topic || `Position ${index + 1}`}>
          <header>
            <label>Topic<input required maxLength={100} autoFocus={row.id === added && !row.topic} value={row.topic} onChange={(event) => change(row.id, { topic: event.target.value })} /></label>
            {canManage && <button type="button" className="icon-button" aria-label={`Remove ${row.topic || `position ${index + 1}`}`} onClick={() => edit((current) => current.filter((item) => item.id !== row.id))}><Trash2 /></button>}
          </header>
          <label>What you ask for<textarea required rows={3} maxLength={2000} autoFocus={row.id === added && !!row.topic} placeholder={canManage ? suggestedTopics.find(([topic]) => sameTopic(topic, row.topic))?.[1] : undefined} value={row.standard} onChange={(event) => change(row.id, { standard: event.target.value })} /></label>
          {(canManage || row.fallback || row.never) && <div className="form-split">
            <label>What you can accept instead<textarea rows={3} maxLength={2000} placeholder={canManage ? 'Optional' : undefined} value={row.fallback} onChange={(event) => change(row.id, { fallback: event.target.value })} /></label>
            <label>What you never agree to<textarea rows={3} maxLength={2000} placeholder={canManage ? 'Optional' : undefined} value={row.never} onChange={(event) => change(row.id, { never: event.target.value })} /></label>
          </div>}
        </section>)}
        {canManage && rows.length < 60 && <div className="position-topics">
          <span id="position-topics-label">Add a topic</span>
          <div role="group" aria-labelledby="position-topics-label">
            {unused.map(([topic]) => <button key={topic} type="button" onClick={() => add(topic)}><Plus />{topic}</button>)}
            <button type="button" onClick={() => add()}><Plus />Your own topic</button>
          </div>
        </div>}
      </fieldset>
      {twice && <p role="alert">“{twice.topic.trim()}” is listed twice. Use each topic once.</p>}
      {canManage ? <footer>
        <button className="button button-accent" disabled={busy || !changed || !!twice}>{busy ? <><BusyMark /> Saving…</> : <><Save /> Save positions</>}</button>
        <span role="status">{saved && !changed ? 'Positions saved.' : ''}</span>
      </footer> : <p>Only a company administrator can change these.</p>}
      {stored.updatedAt && <small>Last changed {new Date(stored.updatedAt).toLocaleDateString(undefined, { dateStyle: 'long' })}{stored.updatedBy ? ` by ${stored.updatedBy}` : ''}.</small>}
    </>}
  </form>;
}
