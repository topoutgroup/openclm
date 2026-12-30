const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const MAX_BYTES = 300_000;

/**
 * Reads a logo that someone picked. One file is enough for every use: the server makes the PNG copies that
 * emails and PDFs need. An SVG with live text only names its font, which the server and other people may not
 * have, so it becomes a large PNG here, where the person who picked it can see that it looks right.
 */
export async function readBrandImage(file: File): Promise<string> {
  if (!TYPES.includes(file.type) || file.size > MAX_BYTES) throw new Error('Use a PNG, JPEG, WebP, or SVG image smaller than 300 KB.');
  if (file.type === 'image/svg+xml') {
    const svg = await file.text();
    if (/<(?:\w+:)?text[\s>]/i.test(svg)) return drawSvg(svg);
  }
  return dataUrl(file);
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('This image could not be read.'));
    reader.readAsDataURL(blob);
  });
}

async function drawSvg(source: string): Promise<string> {
  const unreadable = new Error('This SVG could not be read. Try exporting it again, or use a PNG.');
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement;
  if (root.localName !== 'svg') throw unreadable;
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const length = (name: string) => { const value = root.getAttribute(name) ?? ''; return value.endsWith('%') ? NaN : parseFloat(value); };
  const [width, height] = [length('width') || box[2] || 300, length('height') || box[3] || 150];
  if (box.length !== 4) root.setAttribute('viewBox', `0 0 ${width} ${height}`);

  // An SVG in an image element runs no scripts and loads nothing from elsewhere.
  for (const longest of [2000, 1400, 1000, 700, 480]) {
    const scale = longest / Math.max(width, height); const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
    // Some browsers draw an SVG only when it has a size in pixels.
    root.setAttribute('width', String(canvas.width)); root.setAttribute('height', String(canvas.height));
    const image = new Image(); image.src = await dataUrl(new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' }));
    try { await image.decode(); } catch { throw unreadable; }
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (png && png.size <= MAX_BYTES) return dataUrl(png);
  }
  throw new Error('This SVG is too detailed to use as a logo. Use a PNG smaller than 300 KB.');
}
