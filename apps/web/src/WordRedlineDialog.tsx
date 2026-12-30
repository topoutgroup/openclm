import { lazy, Suspense, useRef, useState, type FormEvent } from "react";
import { Download, FileUp, Save, X } from "lucide-react";
import type { UploadWordDocument } from "@bytecrunch/contracts-domain";
import { saveFile, toUpload } from "./api";
import { BusyMark, Dialog, IconButton, InlineAlert } from "./components";
import type { WordDocumentHandle } from "./WordDocument";

const WordDocument = lazy(() => import("./WordDocument"));

/** Full-screen Word editor where every edit is a tracked change. The file can also be edited in Word and uploaded again. */
export default function WordRedlineDialog({ title, source, fileName, userName, onSave, onClose }: {
  title: string;
  source: Blob;
  fileName: string;
  userName: string;
  /** Says whether the file held any changes. */
  onSave: (document: UploadWordDocument) => Promise<boolean>;
  onClose: () => void;
}) {
  const editor = useRef<WordDocumentHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [ready, setReady] = useState(false);
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  function close() {
    if (changed && !window.confirm("Close without saving? Your new suggestions will be lost.")) return;
    onClose();
  }
  async function save(read: () => Promise<Blob>) {
    try {
      setBusy(true);
      setError(undefined);
      if (await onSave(await toUpload(await read(), fileName))) onClose();
      else setError("The wording is the same as in the agreement, so there is nothing to suggest.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your changes could not be saved.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog labelledBy="word-redline-title" onClose={close} busy={busy} overlayClassName="modal-backdrop word-editor-backdrop" className="modal word-editor">
      <form onSubmit={(event: FormEvent) => { event.preventDefault(); if (editor.current) void save(editor.current.save); }}>
        <header>
          <div>
            <span className="bc-eyebrow bc-text-orange">// SUGGEST CHANGES</span>
            <h2 id="word-redline-title">{title}</h2>
          </div>
          <div className="word-editor-actions">
            <button type="button" className="button button-secondary" disabled={busy} onClick={() => saveFile(source, fileName)}><Download /> Download for Word</button>
            <input ref={picker} type="file" hidden accept=".docx" aria-label="Edited Word file" onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (!/\.docx$/i.test(file.name)) return setError("Choose a Word document in .docx format.");
              if (changed && !window.confirm("Use this file instead? Your new suggestions in the editor will be lost.")) return;
              void save(async () => file);
            }} />
            <button type="button" className="button button-secondary" disabled={busy} onClick={() => picker.current?.click()}><FileUp /> Upload edited file</button>
            <button className="button button-accent" disabled={busy || !ready}>
              {busy ? <><BusyMark /> Saving…</> : <><Save /> Save suggestions</>}
            </button>
            <IconButton label="Close editor" disabled={busy} onClick={close}><X /></IconButton>
          </div>
        </header>
        <p className="word-editor-note">
          Type in the document: each edit becomes a redline that the other side can accept or reject. You can also edit the file in Word and upload it, and every difference in wording is found. Changes to formatting and pictures are not kept, so ask for those in a comment. Nothing is shared until you send it.
        </p>
        {error && <InlineAlert onDismiss={() => setError(undefined)}>{error}</InlineAlert>}
      </form>
      <Suspense fallback={<p className="pdf-preview-status" role="status"><BusyMark /> Loading the editor…</p>}>
        <WordDocument ref={editor} source={source} fileName={fileName} userName={userName} suggesting onReady={() => setReady(true)} onChange={() => setChanged(true)} />
      </Suspense>
    </Dialog>
  );
}
