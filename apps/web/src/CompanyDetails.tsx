import { useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import type { CustomerEntity } from '@bytecrunch/contracts-domain';
import { api } from './api';
import { BusyMark } from './components';

const detailsOf = (entity: CustomerEntity) => ({ legalName: entity.legalName, businessAddress: entity.businessAddress ?? '', registrationNumber: entity.registrationNumber ?? '', jurisdiction: entity.jurisdiction ?? '' });

export function CompanyDetails({ entity, canManage, onSaved, onError }: { entity: CustomerEntity; canManage: boolean; onSaved: (entity: CustomerEntity) => void; onError: (message: string | undefined) => void }) {
  const [details, setDetails] = useState(() => detailsOf(entity));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const change = (values: Partial<typeof details>) => { setSaved(false); setDetails((current) => ({ ...current, ...values })); };
  const save = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); onError(undefined);
    try {
      const updated = await api.updateEntityProfile({
        legalName: details.legalName.trim(),
        businessAddress: details.businessAddress.trim() || null,
        registrationNumber: details.registrationNumber.trim() || null,
        jurisdiction: details.jurisdiction.trim() || null,
      });
      setDetails(detailsOf(updated)); setSaved(true); onSaved(updated);
    } catch (cause) { onError(cause instanceof Error ? cause.message : 'Could not save the company details.'); }
    finally { setBusy(false); }
  };
  return <form className="settings-form" onSubmit={(event) => void save(event)}>
    <span className="bc-eyebrow bc-text-orange">// COMPANY</span>
    <h2>Company details</h2>
    <p>New agreements use these details for your side. Agreements you have already created keep the details they were created with.</p>
    <fieldset disabled={!canManage || busy}>
      <label>Legal name<input required maxLength={200} value={details.legalName} onChange={(event) => change({ legalName: event.target.value })} /></label>
      <label>Business address<textarea rows={3} maxLength={500} value={details.businessAddress} onChange={(event) => change({ businessAddress: event.target.value })} /></label>
      <div className="form-split">
        <label>Registration number<input maxLength={100} value={details.registrationNumber} onChange={(event) => change({ registrationNumber: event.target.value })} /></label>
        <label>Jurisdiction<input maxLength={100} value={details.jurisdiction} onChange={(event) => change({ jurisdiction: event.target.value })} /></label>
      </div>
    </fieldset>
    {canManage ? <footer>
      <button className="button button-accent" disabled={busy || !details.legalName.trim() || JSON.stringify(details) === JSON.stringify(detailsOf(entity))}>{busy ? <><BusyMark /> Saving…</> : <><Save /> Save details</>}</button>
      <span role="status">{saved ? 'Company details saved.' : ''}</span>
    </footer> : <p>Only a company administrator can change these.</p>}
  </form>;
}
