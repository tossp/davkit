import { decodeText, parsePropertyLine } from '../content/index.js';
import type { Property } from '../content/index.js';
import type { ContactProperty, ContactVersion } from './types.js';

// This checks header syntax, not property-specific parameter vocabularies.
const parameterItem = '(?:"[^"]*"|[^":;,]+)';
const headerPattern = new RegExp(
  `^(?:[a-z0-9-]+\\.)?[a-z0-9-]+(?:;[a-z0-9-]+=${parameterItem}(?:,${parameterItem})*)*$`, 'i',
);
const structuredOrList = new Set([
  'N', 'ADR', 'ORG', 'NICKNAME', 'CATEGORIES', 'GENDER', 'CLIENTPIDMAP',
]);
const textNames = new Set([
  'VERSION', 'FN', 'EMAIL', 'NOTE', 'TITLE', 'ROLE', 'PRODID', 'NAME',
  'LABEL', 'SORT-STRING', 'CLASS', 'KIND',
]);
const uriNames = new Set(['SOURCE', 'URL', 'IMPP', 'FBURL', 'CALADRURI', 'CALURI']);
const uriNames4 = new Set([
  'UID', 'TEL', 'PHOTO', 'LOGO', 'SOUND', 'KEY', 'GEO', 'MEMBER', 'RELATED',
]);

/** Shared parser owns splitting; vCard adds its token/quote and Unicode constraints. */
export function validateProperty(property: Property): void {
  if (!headerPattern.test(property.prefix)) throw new Error('Invalid vCard property header');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(property.line.text)) {
    throw new Error('Unsupported control character in vCard property');
  }
  for (const character of property.line.text) {
    const point = character.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) throw new Error('Invalid Unicode in vCard property');
  }
}

function singleParameter(property: Property, name: string): string | undefined {
  const values = property.parameters.get(name);
  if (!values) return undefined;
  if (values.length !== 1) throw new Error(`Expected one ${name} parameter value`);
  return values[0]?.toUpperCase();
}

function decodeParameter(value: string): string {
  return value.replace(/\^(\^|n|')/g, (_, escaped: string) => {
    if (escaped === 'n') return '\n';
    if (escaped === "'") return '"';
    return '^';
  });
}

/** Return the unsupported declaration without attempting any legacy conversion. */
function unsupportedEncoding(property: Property): string | undefined {
  const charset = singleParameter(property, 'CHARSET');
  if (charset !== undefined && charset !== 'UTF-8') {
    return 'CHARSET';
  }
  const encoding = singleParameter(property, 'ENCODING');
  if (encoding !== undefined && encoding !== 'B' && encoding !== 'BASE64') {
    return 'ENCODING';
  }
  return undefined;
}

/** Existing non-identity legacy values and binary data remain opaque, not decoded. */
export function projectProperty(property: Property, version: ContactVersion): ContactProperty {
  const parameters = new Map<string, readonly string[]>();
  for (const [key, values] of property.parameters) {
    parameters.set(key, version === '4.0' ? values.map(decodeParameter) : [...values]);
  }
  const identifier = property.prefix.split(';', 1)[0]!;
  const dot = identifier.indexOf('.');
  const result: ContactProperty = {
    name: property.name,
    ...(dot < 0 ? {} : { group: identifier.slice(0, dot) }),
    parameters,
    rawValue: property.value,
  };
  const unsupported = unsupportedEncoding(property);
  if (unsupported) {
    if (property.name === 'FN' || property.name === 'UID') {
      throw new Error(`Unsupported legacy ${unsupported} in vCard ${property.name}`);
    }
    return result;
  }
  const type = singleParameter(property, 'VALUE') ?? defaultType(property.name, version);
  if (property.parameters.has('ENCODING') || structuredOrList.has(property.name) ||
      (property.name === 'GEO' && version === '3.0')) return result;
  if (type === 'TEXT') return { ...result, value: decodeText(property.value) };
  if (type === 'URI' || type === 'PHONE-NUMBER') return { ...result, value: property.value };
  return result;
}

function defaultType(name: string, version: ContactVersion): string | undefined {
  if (uriNames.has(name) || (version === '4.0' && uriNames4.has(name))) return 'URI';
  if (textNames.has(name) || (version === '3.0' && name === 'UID') ||
      (version === '4.0' && name === 'TZ')) return 'TEXT';
  if (version === '3.0' && name === 'TEL') return 'PHONE-NUMBER';
  return undefined;
}

/** Input lines are logical, never physical fragments; identity and boundaries are reserved. */
export function propertyGroups(lines: readonly string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const line of lines) {
    const property = parsePropertyLine(line);
    validateProperty(property);
    assertEditable(property.name);
    const unsupported = unsupportedEncoding(property);
    if (unsupported) throw new Error(`Unsupported legacy ${unsupported} in vCard property input`);
    const group = groups.get(property.name) ?? [];
    group.push(line);
    groups.set(property.name, group);
  }
  return groups;
}

export function assertEditable(name: string): void {
  if (name === 'VERSION' || name === 'UID' || name === 'BEGIN' || name === 'END') {
    throw new Error(`Cannot edit protected ${name} property`);
  }
}
