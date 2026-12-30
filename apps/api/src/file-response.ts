/** A private download that the browser never guesses the type of. */
export function fileResponse(bytes: Uint8Array, mediaType: string, fileName: string): Response {
  const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return new Response(Uint8Array.from(bytes), { headers: { 'content-type': mediaType, 'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
}
