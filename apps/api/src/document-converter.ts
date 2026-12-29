import { config } from './config.js';

export function documentConverterConfigured(): boolean { return Boolean(config.DOCUMENT_CONVERTER_URL); }

export function assertDocumentConverter(): void {
  if (!documentConverterConfigured()) throw new Error('Word documents cannot be converted to PDF on this installation yet. Ask an administrator to set DOCUMENT_CONVERTER_URL.');
}

/** Sends a Word file to the isolated Gotenberg service and returns the PDF. */
export async function convertDocxToPdf(bytes: Uint8Array): Promise<Uint8Array> {
  assertDocumentConverter();
  const form = new FormData();
  form.append('files', new Blob([Uint8Array.from(bytes)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'document.docx');
  let response: Response;
  try { response = await fetch(new URL('/forms/libreoffice/convert', config.DOCUMENT_CONVERTER_URL), { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) }); }
  catch (error) {
    console.error(JSON.stringify({ event: 'document_conversion_failed', message: error instanceof Error ? error.message : 'Unknown error' }));
    throw new Error('The document conversion service is unavailable. Try again in a moment.');
  }
  const pdf = new Uint8Array(await response.arrayBuffer());
  if (!response.ok || new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') {
    console.error(JSON.stringify({ event: 'document_conversion_failed', status: response.status }));
    throw new Error('This Word document could not be converted to PDF.');
  }
  return pdf;
}
