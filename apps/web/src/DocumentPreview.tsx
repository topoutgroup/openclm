import { useEffect, useRef, useState } from "react";
import { TextLayer, getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type RenderTask } from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { BusyMark } from "./components";

GlobalWorkerOptions.workerPort = new PdfWorker();

/** Shows the PDF that would be signed, page by page. Pass a new `version` to load it again. */
export default function DocumentPreview({ load, version }: { load: () => Promise<Blob>; version: string }) {
  const pages = useRef<HTMLDivElement>(null);
  const loader = useRef(load);
  loader.current = load;
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    let render: RenderTask | undefined;
    setState("loading");
    void (async () => {
      try {
        const data = await (await loader.current()).arrayBuffer();
        if (!active) return;
        task = getDocument({ data });
        const document = await task.promise;
        const rendered: HTMLElement[] = [];
        for (let number = 1; number <= document.numPages; number++) {
          const page = await document.getPage(number);
          const viewport = page.getViewport({ scale: 1 });
          // Drawn once at a resolution that stays sharp when CSS fits the page to its column.
          const scale = Math.max(2, window.devicePixelRatio * 1.5);
          const sheet = window.document.createElement("div");
          sheet.className = "pdf-page";
          sheet.setAttribute("role", "group");
          sheet.setAttribute("aria-label", `Page ${number} of ${document.numPages}`);
          sheet.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
          sheet.style.setProperty("--pdf-page-width", String(viewport.width));
          const canvas = window.document.createElement("canvas");
          const scaled = page.getViewport({ scale });
          canvas.width = Math.floor(scaled.width);
          canvas.height = Math.floor(scaled.height);
          canvas.setAttribute("aria-hidden", "true");
          render = page.render({ canvas, viewport: scaled });
          await render.promise;
          const text = window.document.createElement("div");
          text.className = "pdf-text";
          await new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render();
          // The text layer sizes itself with rounded pixel values, but this page is fluid.
          text.style.width = text.style.height = "";
          if (!active) return;
          sheet.append(canvas, text);
          rendered.push(sheet);
        }
        pages.current?.replaceChildren(...rendered);
        setState("ready");
      } catch (cause) {
        if (!active) return;
        setMessage(cause instanceof Error ? cause.message : "The document could not be shown.");
        setState("failed");
      }
    })();
    return () => {
      active = false;
      render?.cancel();
      void task?.destroy();
    };
  }, [version, attempt]);

  return (
    <div className="pdf-preview" aria-busy={state === "loading"}>
      {state === "loading" && (
        <p className="pdf-preview-status" role="status"><BusyMark /> Preparing the document…</p>
      )}
      {state === "failed" && (
        <div className="pdf-preview-status" role="alert">
          <p>{message}</p>
          <button className="button button-secondary button-small" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
        </div>
      )}
      <div ref={pages} className="pdf-pages" hidden={state === "failed"} />
    </div>
  );
}
