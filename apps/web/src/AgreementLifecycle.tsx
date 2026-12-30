import { useState } from "react";
import { X } from "lucide-react";
import type { Agreement } from "@bytecrunch/contracts-domain";
import { BusyMark, Dialog, IconButton } from "./components";

export type EndingAction = "cancel" | "decline" | "take-back";

/** Ends an agreement or takes it back, after saying what that does to the signatures given so far. */
export function EndAgreementDialog({ action, agreement, busy, onClose, onConfirm }: {
  action: EndingAction; agreement: Agreement; busy: boolean; onClose: () => void; onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const signed = agreement.participants.filter((item) => item.signature).map((item) => item.name);
  const copy = {
    cancel: { title: agreement.status === "draft" ? "Cancel this draft?" : "Cancel this agreement?", body: agreement.status === "draft" ? "Nobody will be told, because it was never sent. This can't be undone." : "Nobody will be able to review or sign it any more. We'll email the people involved. This can't be undone.", keep: "Keep agreement", confirm: "Cancel agreement", working: "Cancelling…" },
    decline: { title: "Decline to sign?", body: "This ends the agreement for everyone, and we'll tell the sender. This can't be undone. To ask for different wording instead, propose changes.", keep: "Go back", confirm: "Decline agreement", working: "Declining…" },
    "take-back": { title: "Take back to correct?", body: "The other side can't review or sign until you send it again. We'll email the people involved.", keep: "Go back", confirm: "Take back", working: "Taking back…" },
  }[action];
  return (
    <Dialog labelledBy="end-agreement-title" onClose={onClose} busy={busy} className="modal end-agreement-dialog">
      <header>
        <h2 id="end-agreement-title">{copy.title}</h2>
        <IconButton disabled={busy} label="Close" onClick={onClose}><X /></IconButton>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); onConfirm(reason.trim()); }}>
        <p>{copy.body}</p>
        {signed.length > 0 && <p>{signed.length === 1 ? `${signed[0]} has already signed. That signature will no longer count.` : `${signed.join(", ")} have already signed. Those signatures will no longer count.`}</p>}
        {action !== "take-back" && (
          <label>
            Reason (optional)
            <textarea rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} />
            <small>Both sides can see this.</small>
          </label>
        )}
        <footer>
          <button type="button" className="button button-secondary" disabled={busy} onClick={onClose}>{copy.keep}</button>
          <button type="submit" className={`button ${action === "take-back" ? "button-accent" : "button-danger"}`} disabled={busy}>
            {busy ? <><BusyMark /> {copy.working}</> : copy.confirm}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

/** What to say about an agreement that ended without being signed, or null if it did not. */
export function closedMessage(agreement: Agreement): { title: string; body: string } | null {
  if (!["voided", "declined"].includes(agreement.status)) return null;
  const { closure } = agreement; const cancelled = agreement.status === "voided";
  const who = closure ? `${closure.byName} ${cancelled ? "cancelled" : "declined"} it on ${new Date(closure.at).toLocaleDateString()}.` : "";
  return { title: cancelled ? "Agreement cancelled" : "Agreement declined", body: [who, closure?.reason ? `Reason: ${closure.reason}` : "", "It can no longer be changed or signed."].filter(Boolean).join(" ") };
}
