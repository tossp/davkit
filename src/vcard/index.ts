import { randomUUID } from 'node:crypto';
import {
  assertTextProperty, escapeText, foldLine, parseDocument, properties,
  replaceText, singleProperty,
} from '../content/index.js';
import { applyEdits, propertyEdits } from '../content/edit.js';
import { assertEditable, projectProperty, propertyGroups, validateProperty } from './properties.js';
import { firstPropertyEdits } from './first.js';
import type { Contact, BuildContactOptions, UpdateContactOptions } from './types.js';

export type {
  Contact, ContactProperty, ContactVersion, BuildContactOptions, UpdateContactOptions,
  FirstContactProperties,
} from './types.js';
export type { ContentValidationIssue, ContentValidationResult } from '../content/validation.js';
export { validateContact } from './validation.js';

function readContact(raw: string) {
  const document = parseDocument(raw, 'VCARD');
  const { root } = document;
  if (root.children.length) throw new Error('Nested components are not allowed in a vCard');
  const versionProperty = singleProperty(root, 'VERSION');
  const version = versionProperty.value;
  if (version !== '3.0' && version !== '4.0') {
    throw new Error('Only vCard 3.0 and 4.0 are supported');
  }
  if (versionProperty.prefix.toUpperCase() !== 'VERSION') {
    throw new Error('VERSION must not have a group or parameters');
  }
  const names = properties(root, 'FN');
  if (!names.length || (version === '3.0' && names.length !== 1)) {
    throw new Error(version === '3.0' ? 'Expected exactly one FN property' : 'Expected an FN property');
  }
  for (const name of names) assertTextProperty(name);
  const identities = properties(root, 'UID');
  if (identities.length > 1) throw new Error('Expected at most one UID property');
  const identity = identities[0];
  if (identity) {
    if (version === '3.0') assertTextProperty(identity);
    else {
      const type = identity.parameters.get('VALUE');
      if (identity.parameters.has('ENCODING') ||
          (type && (type.length !== 1 || !/^(TEXT|URI)$/i.test(type[0] ?? '')))) {
        throw new Error('UID must have a TEXT or URI value');
      }
    }
  }
  const projected = root.properties.map(property => {
    validateProperty(property);
    return projectProperty(property, version);
  });
  for (const property of projected) {
    if ((property.name === 'FN' || property.name === 'UID') && !property.value?.trim()) {
      throw new Error(`${property.name} must not be empty`);
    }
  }
  const name = projected.find(property => property.name === 'FN')!.value!;
  const uid = projected.find(property => property.name === 'UID')?.value;
  const contact: Contact = {
    version, name, raw, properties: projected,
    ...(uid === undefined ? {} : { uid }),
  };
  return { document, contact };
}

/** Parse exactly one card, preserving all source properties; not a full RFC validator. */
export function parseContact(raw: string): Contact {
  return readContact(raw).contact;
}

/** Create a card with a TEXT UID (explicit VALUE=text in 4.0), without inferring N or REV. */
export function buildContact(options: BuildContactOptions): string {
  const version = options.version === undefined ? '4.0' : options.version;
  if (version !== '3.0' && version !== '4.0') {
    throw new Error('Only vCard 3.0 and 4.0 are supported');
  }
  const groups = propertyGroups(options.properties ?? []);
  if (groups.has('FN')) throw new Error('name and properties conflict for FN');
  const uid = options.uid ?? randomUUID();
  const lines = [
    'BEGIN:VCARD', `VERSION:${version}`,
    `UID${version === '4.0' ? ';VALUE=text' : ''}:${escapeText(uid)}`,
    `FN:${escapeText(options.name)}`, ...(options.properties ?? []), 'END:VCARD',
  ];
  const raw = lines.map(line => foldLine(line, '\r\n') + '\r\n').join('');
  readContact(raw);
  return raw;
}

/** Edit the first FN, selected first properties or entire groups; never refresh REV implicitly. */
export function updateContact(raw: string, options: UpdateContactOptions): string {
  const { document, contact } = readContact(raw);
  const groups = propertyGroups(options.properties ?? []);
  if (options.name !== undefined && groups.has('FN')) {
    throw new Error('name and properties conflict for FN');
  }
  for (const input of options.removeProperties ?? []) {
    if (!/^[a-z0-9-]+$/i.test(input)) throw new Error('Expected a base property name for removal');
    const name = input.toUpperCase();
    assertEditable(name);
    if (groups.get(name)?.length || (name === 'FN' && options.name !== undefined)) {
      throw new Error(`Remove and set conflict for ${name}`);
    }
    groups.set(name, []);
  }
  const edits = [
    ...propertyEdits(document, document.root, groups),
    ...firstPropertyEdits(document, contact.version, options.firstProperties ?? {}, groups),
  ];
  if (options.name !== undefined) {
    const first = properties(document.root, 'FN')[0]!;
    const { line } = first;
    edits.push({
      start: line.start,
      end: line.end,
      text: foldLine(`${first.prefix}:${escapeText(options.name)}`, line.ending || document.newline) +
        line.ending,
    });
  }
  if (!edits.length) return raw;
  const result = applyEdits(raw, edits);
  readContact(result);
  return result;
}

/** Edit the single card's FN display name, never its structured N property.
 * This legacy entry point retains its strict unique-FN and empty-name behavior.
 */
export function updateContactName(raw: string, name: string): string {
  const document = parseDocument(raw, 'VCARD');
  const version = singleProperty(document.root, 'VERSION');
  if (version.value !== '3.0' && version.value !== '4.0') {
    throw new Error('Only vCard 3.0 and 4.0 are supported');
  }
  return replaceText(document, singleProperty(document.root, 'FN'), name);
}
