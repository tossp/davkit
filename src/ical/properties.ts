import {
  assertTextProperty, decodeText, parsePropertyLine,
} from '../content/index.js';
import type { Component, Property } from '../content/index.js';

const textNames = new Set([
  'UID', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'COMMENT', 'CONTACT', 'CATEGORIES',
  'RESOURCES', 'PRODID', 'STATUS', 'CLASS', 'TRANSP', 'ACTION', 'RELATED-TO',
]);
const header = /^(?:[a-z0-9-]+\.)?[a-z0-9-]+(?:;[a-z0-9-]+=(?:"[^"\r\n]*"|[^":;,\r\n]+)(?:,(?:"[^"\r\n]*"|[^":;,\r\n]+))*)*$/i;

/** Validate an explicit logical input without interpreting unknown vendor values. */
export function validatePropertySyntax(property: Property): void {
  if (!header.test(property.prefix)) throw new Error('Invalid calendar property header');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(property.line.text)) {
    throw new Error('Unsupported control character in calendar property');
  }
  for (const character of property.line.text) {
    const point = character.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) throw new Error('Invalid Unicode in calendar property');
  }
}

export function parameter(property: Property, name: string): string | undefined {
  const values = property.parameters.get(name);
  if (!values) return undefined;
  if (values.length !== 1 || !values[0]) throw new Error(`Expected one ${name} parameter`);
  return values[0];
}

/** Scalar TEXT never truncates at a comma; invalid escapes are not repaired silently. */
export function scalarText(property: Property): string {
  validatePropertySyntax(property);
  assertTextProperty(property);
  if (!/^(?:[^\\]|\\[\\,;nN])*$/.test(property.value)) {
    throw new Error(`Invalid TEXT escape on ${property.name}`);
  }
  return decodeText(property.value);
}

export function isText(property: Property): boolean {
  const declared = property.parameters.get('VALUE');
  return declared ? declared.length === 1 && declared[0]?.toUpperCase() === 'TEXT'
    : textNames.has(property.name);
}

export function identity(component: Component): { uid: string; recurrence: Property | null } {
  const uids = component.properties.filter(property => property.name === 'UID');
  const recurrences = component.properties.filter(property => property.name === 'RECURRENCE-ID');
  if (uids.length !== 1 || !uids[0] || recurrences.length > 1) {
    throw new Error('Invalid or ambiguous calendar component identity');
  }
  const uid = scalarText(uids[0]);
  if (!uid) throw new Error('Calendar UID must not be empty');
  return { uid, recurrence: recurrences[0] ?? null };
}

export function assertEditable(name: string): void {
  if (['UID', 'RECURRENCE-ID', 'BEGIN', 'END'].includes(name)) {
    throw new Error(`Cannot edit protected ${name} property`);
  }
}

export function propertyGroups(lines: readonly string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const line of lines) {
    const property = parsePropertyLine(line);
    validatePropertySyntax(property);
    assertEditable(property.name);
    const group = groups.get(property.name) ?? [];
    group.push(line);
    groups.set(property.name, group);
  }
  return groups;
}

export function removalName(name: string): string {
  if (!/^[a-z0-9-]+$/i.test(name)) throw new Error('Expected a basic property name');
  const upper = name.toUpperCase();
  assertEditable(upper);
  return upper;
}
