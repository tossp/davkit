import { escapeText, foldLine, parsePropertyLine, properties } from '../content/index.js';
import type { Document, Property } from '../content/index.js';
import type { ContentEdit } from '../content/edit.js';
import { validateProperty } from './properties.js';
import type { ContactVersion, FirstContactProperties } from './types.js';

/** Preserve declarations rather than silently converting URI, phone-number or legacy data. */
function targetType(property: Property, version: ContactVersion): string {
  if (property.parameters.has('ENCODING')) {
    throw new Error('Unsupported ENCODING on first vCard property');
  }
  const charset = property.parameters.get('CHARSET');
  if (charset && (charset.length !== 1 || charset[0]?.toUpperCase() !== 'UTF-8')) {
    throw new Error('Unsupported CHARSET on first vCard property');
  }
  const declared = property.parameters.get('VALUE');
  let fallback = 'TEXT';
  if (property.name === 'TEL') fallback = version === '3.0' ? 'PHONE-NUMBER' : 'URI';
  const type = declared?.[0]?.toUpperCase() ?? fallback;
  const supported = type === 'TEXT' || (property.name === 'TEL' &&
    (type === 'URI' || (version === '3.0' && type === 'PHONE-NUMBER')));
  if ((declared && declared.length !== 1) || !supported) {
    throw new Error('Unsupported VALUE on first vCard property');
  }
  return type;
}

function serialize(name: string, value: unknown, type: string): string {
  if (name === 'ORG') {
    if (!Array.isArray(value) || value.length === 0) {
      throw new TypeError('First ORG requires a nonempty array of TEXT components');
    }
    // Array.from also exposes sparse holes, which must not silently become empty components.
    return Array.from(value, component => {
      if (typeof component !== 'string') throw new TypeError('Expected a TEXT ORG component');
      return escapeText(component);
    }).join(';');
  }
  if (typeof value !== 'string') throw new TypeError('Expected a string for first vCard property');
  if (type === 'TEXT') return escapeText(value);
  // URI and phone-number are not TEXT; never escape punctuation or normalize line breaks.
  if (/[\r\n]/.test(value)) throw new Error('Expected a single-line URI or phone-number');
  return value;
}

/** Source-order first edits; whole-group updates were validated separately by the caller. */
export function firstPropertyEdits(
  document: Document,
  version: ContactVersion,
  updates: FirstContactProperties,
  groups: ReadonlyMap<string, readonly string[]>,
): ContentEdit[] {
  const edits: ContentEdit[] = [];
  let additions = '';
  for (const [key, value] of Object.entries(updates)) {
    if (key !== 'email' && key !== 'tel' && key !== 'org' && key !== 'note') {
      throw new Error('Unsupported first vCard property key');
    }
    if (value === undefined) continue;
    const name = key.toUpperCase();
    if (groups.has(name)) throw new Error(`First and whole-group edits conflict for ${name}`);
    const first = properties(document.root, name)[0];
    const target = first ?? parsePropertyLine(`${name}:`);
    // Even deletion rejects unsupported targets; explicit whole-group removal remains available.
    const type = targetType(target, version);
    if (value === null) {
      if (first) edits.push({ start: first.line.start, end: first.line.end, text: '' });
      continue;
    }
    const logical = `${target.prefix}:${serialize(name, value, type)}`;
    validateProperty(parsePropertyLine(logical));
    if (first && logical === first.line.text) continue;
    const newline = first?.line.ending || document.newline;
    const text = foldLine(logical, newline) + newline;
    if (first) edits.push({ start: first.line.start, end: first.line.end, text });
    else additions += text;
  }
  if (additions) {
    edits.push({ start: document.root.end.start, end: document.root.end.start, text: additions });
  }
  return edits;
}
