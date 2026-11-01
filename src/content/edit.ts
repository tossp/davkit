import { foldLine, properties } from './index.js';
import type { Component, Document } from './index.js';

export interface ContentEdit {
  start: number;
  end: number;
  text: string;
}

/** Build non-overlapping edits from validated property groups. Empty groups delete. */
export function propertyEdits(
  document: Document,
  component: Component,
  updates: ReadonlyMap<string, readonly string[]>,
): ContentEdit[] {
  const edits: ContentEdit[] = [];
  let additions = '';
  for (const [name, lines] of updates) {
    const matches = properties(component, name);
    const first = matches[0];
    const newline = first?.line.ending || document.newline;
    const replacement = lines.map(line => foldLine(line, newline) + newline).join('');
    if (!first) {
      additions += replacement;
      continue;
    }
    matches.forEach((property, index) => edits.push({
      start: property.line.start,
      end: property.line.end,
      text: index === 0 ? replacement : '',
    }));
  }
  if (additions) edits.push({ start: component.end.start, end: component.end.start, text: additions });
  return edits;
}

/** Apply edits using offsets from the original parsed document. */
export function applyEdits(raw: string, edits: readonly ContentEdit[]): string {
  let result = raw;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  }
  return result;
}
