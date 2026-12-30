export interface DiffLine { start: number; end: number; /** Lines with the same value look alike in the document. */ style: string; /** The break after this line can be removed. */ soft: boolean }
export interface DiffEdit { start: number; end: number; text: string }

const MAX_LINE_CELLS = 6_000_000;
const MAX_WORD_CELLS = 400_000;
const MAX_PAIRS = 2_500;
const words = (text: string) => text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
const same = (text: string) => text.replace(/[\u00a0\u2007\u202f]/g, ' ');

/** Matching positions of two lists, in order. */
function commonItems(before: string[], after: string[], limit: number): Array<[number, number]> | undefined {
  let start = 0; let beforeEnd = before.length; let afterEnd = after.length;
  while (start < beforeEnd && start < afterEnd && before[start] === after[start]) start++;
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) { beforeEnd--; afterEnd--; }
  const height = beforeEnd - start; const width = afterEnd - start; if (height * width > limit) return undefined;
  const table = Array.from({ length: height + 1 }, () => new Uint32Array(width + 1));
  for (let i = height - 1; i >= 0; i--) for (let j = width - 1; j >= 0; j--) table[i]![j] = before[start + i] === after[start + j] ? 1 + table[i + 1]![j + 1]! : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const pairs: Array<[number, number]> = Array.from({ length: start }, (_, index) => [index, index]);
  for (let i = 0, j = 0; i < height && j < width;) {
    if (before[start + i] === after[start + j]) pairs.push([start + i++, start + j++]);
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) i++; else j++;
  }
  for (let index = 0; beforeEnd + index < before.length; index++) pairs.push([beforeEnd + index, afterEnd + index]);
  return pairs;
}

function similarity(before: string, after: string): number {
  const counts = new Map<string, number>(); const left = words(before).filter((word) => /[\p{L}\p{N}]/u.test(word)); const right = words(after).filter((word) => /[\p{L}\p{N}]/u.test(word));
  if (!left.length || !right.length) return 0;
  for (const word of left) counts.set(word, (counts.get(word) ?? 0) + 1);
  let shared = 0; for (const word of right) { const count = counts.get(word) ?? 0; if (count) { shared++; counts.set(word, count - 1); } }
  return 2 * shared / (left.length + right.length);
}

/** Finds which removed line became which added line, so a reworded clause is shown as an edit. */
function pairLines(before: string[], after: string[]): Array<[number, number]> {
  if (before.length * after.length > MAX_PAIRS) return [];
  const score = before.map((left) => after.map((right) => { const value = similarity(left, right); return value >= 0.5 ? value : 0; }));
  const best = Array.from({ length: before.length + 1 }, () => new Float64Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) for (let j = after.length - 1; j >= 0; j--) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, score[i]![j]! ? score[i]![j]! + best[i + 1]![j + 1]! : 0);
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < before.length && j < after.length;) {
    if (score[i]![j]! && best[i]![j] === score[i]![j]! + best[i + 1]![j + 1]!) pairs.push([i++, j++]);
    else if (best[i]![j] === best[i + 1]![j]) i++; else j++;
  }
  return pairs;
}

/** Changes within one line. Nearby changes are joined, unless a field lies between them. */
function diffWords(before: string, after: string, base: number, fields: Array<{ start: number; end: number }>): DiffEdit[] {
  const left = words(before); const right = words(after); const pairs = commonItems(left.map(same), right.map(same), MAX_WORD_CELLS);
  if (!pairs) return [{ start: base, end: base + before.length, text: after }];
  const edits: DiffEdit[] = []; let i = 0; let j = 0; let offset = base;
  for (const [nextLeft, nextRight] of [...pairs, [left.length, right.length] as const]) {
    const removed = left.slice(i, nextLeft).join(''); const text = right.slice(j, nextRight).join('');
    if (removed || text) {
      const previous = edits.at(-1); const gap = previous ? before.slice(previous.end - base, offset - base) : '';
      if (previous && (gap.length <= 8 || !gap.trim()) && !fields.some((field) => field.start >= previous.end && field.end <= offset)) { previous.text += gap + text; previous.end = offset + removed.length; }
      else edits.push({ start: offset, end: offset + removed.length, text });
    }
    offset += removed.length + (left[nextLeft]?.length ?? 0); i = nextLeft + 1; j = nextRight + 1;
  }
  return edits;
}

/** Finds what changed between a part of a document and an edited copy. Edits never cross a break that cannot be removed. */
export function diffLines(text: string, lines: DiffLine[], edited: Array<{ text: string; style: string }>, fields: Array<{ start: number; end: number }>): DiffEdit[] {
  const before = lines.map((line) => text.slice(line.start, line.end)); const after = edited.map((line) => line.text);
  const pairs = commonItems(before.map(same), after.map(same), MAX_LINE_CELLS); if (!pairs) throw new Error('This file differs too much from the agreement to compare it.');
  const edits: DiffEdit[] = [];

  function block(from: number, to: number, first: number, last: number): void {
    const added = after.slice(first, last); const visible = added.some((line) => line.trim());
    if (from === to) {
      if (!visible) return;
      const previous = lines[from - 1]; const next = lines[from]; const style = edited[first]!.style;
      if (previous && (!next || previous.style === style || next.style !== style || !previous.soft)) edits.push({ start: previous.end, end: previous.end, text: `\n${added.join('\n')}` });
      else if (next) edits.push({ start: next.start, end: next.start, text: `${added.join('\n')}\n` });
      return;
    }
    if (!visible && before.slice(from, to).every((line) => !line.trim())) return;
    let content = visible ? added.join('\n') : '';
    for (let start = from; start < to;) {
      let end = start; while (end + 1 < to && lines[end]!.soft) end++;
      const range = { start: lines[start]!.start, end: lines[end]!.end };
      // Without replacement text the empty line goes too, where the document allows it.
      if (!content && start > 0 && lines[start - 1]!.soft) range.start = lines[start - 1]!.end;
      else if (!content && lines[end]!.soft) range.end = lines[end + 1]!.start;
      if (range.end > range.start || content) edits.push({ ...range, text: content });
      content = ''; start = end + 1;
    }
  }

  let i = 0; let j = 0;
  for (const [nextLeft, nextRight] of [...pairs, [before.length, after.length] as const]) {
    const matches = pairLines(before.slice(i, nextLeft), after.slice(j, nextRight)).map(([left, right]) => [i + left, j + right] as const); let left = i; let right = j;
    for (const [matchLeft, matchRight] of matches) {
      block(left, matchLeft, right, matchRight); edits.push(...diffWords(before[matchLeft]!, after[matchRight]!, lines[matchLeft]!.start, fields)); left = matchLeft + 1; right = matchRight + 1;
    }
    block(left, nextLeft, right, nextRight); i = nextLeft + 1; j = nextRight + 1;
  }
  return edits.sort((a, b) => a.start - b.start || a.end - b.end);
}
