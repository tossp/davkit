import { assertTextProperty, decodeText, parseDocument, singleProperty } from '../content/index.js';
import { DavProtocolError } from './errors.js';
import type { DavKind } from './index.js';

export type DavComponent = 'VEVENT' | 'VTODO' | 'VJOURNAL';

export interface DavQueryOptions {
  /** Calendar-only; defaults to VEVENT when another calendar filter is supplied. */
  component?: DavComponent;
  /** Inclusive start / exclusive end, in basic UTC form YYYYMMDDTHHmmssZ. */
  start?: string;
  end?: string;
  /** Case-sensitive exact UID (not a substring), for either DAV kind. */
  uid?: string;
  /** Addressbook-only, case-insensitive FN substring. */
  text?: string;
}

export function queryFilter(kind: DavKind, options: DavQueryOptions): string {
  if (kind !== 'calendar' && kind !== 'addressbook') throw new TypeError('Invalid DAV kind');
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('Invalid DAV query options');
  }
  const keys = ['component', 'start', 'end', 'uid', 'text'];
  if (Object.keys(options).some((key) => !keys.includes(key))) throw new TypeError('Unknown DAV query option');
  const { component, start, end, uid, text } = options;
  if (kind === 'addressbook') {
    if ([component, start, end].some((value) => value !== undefined)) {
      throw new TypeError('Calendar query options require a calendar');
    }
    let filters = '';
    if (uid !== undefined) {
      filters += '<x:prop-filter name="UID">' +
        `<x:text-match collation="i;unicode-casemap" match-type="equals">${xmlText(uid)}</x:text-match></x:prop-filter>`;
    }
    if (text !== undefined) {
      filters += '<x:prop-filter name="FN">' +
        `<x:text-match collation="i;unicode-casemap" match-type="contains">${xmlText(text)}</x:text-match></x:prop-filter>`;
    }
    return filters ? `<x:filter test="allof">${filters}</x:filter>` : '<x:filter/>';
  }
  if (text !== undefined) throw new TypeError('FN text query requires an addressbook');
  if (component !== undefined && !['VEVENT', 'VTODO', 'VJOURNAL'].includes(component)) {
    throw new TypeError('Invalid calendar component');
  }
  if (start !== undefined) validateDate(start);
  if (end !== undefined) validateDate(end);
  if (start !== undefined && end !== undefined && start >= end) {
    throw new TypeError('Calendar query start must precede end');
  }
  if ([component, start, end, uid].every((value) => value === undefined)) {
    return '<x:filter><x:comp-filter name="VCALENDAR"/></x:filter>';
  }
  let filters = '';
  if (start !== undefined || end !== undefined) {
    filters += `<x:time-range${start === undefined ? '' : ` start="${start}"`}${end === undefined ? '' : ` end="${end}"`}/>`;
  }
  if (uid !== undefined) {
    // CalDAV text-match is a substring operation; hasExactUid refines the
    // server candidates without requesting expanded or altered calendar-data.
    filters += '<x:prop-filter name="UID">' +
      `<x:text-match collation="i;octet">${xmlText(uid)}</x:text-match></x:prop-filter>`;
  }
  return '<x:filter><x:comp-filter name="VCALENDAR">' +
    `<x:comp-filter name="${component ?? 'VEVENT'}">${filters}</x:comp-filter></x:comp-filter></x:filter>`;
}

function validateDate(value: string): void {
  if (typeof value !== 'string' || value.length !== 16 || !/^\d{8}T\d{6}Z$/.test(value) || value.startsWith('0000')) {
    throw new TypeError('Calendar query dates require basic UTC date-time');
  }
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T` +
    `${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}.000Z`;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) {
    throw new TypeError('Invalid calendar query date');
  }
}

function xmlText(value: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('Query text must be nonempty');
  for (const character of value) {
    const point = character.codePointAt(0) ?? 0;
    if (!(point === 9 || point === 10 || point === 13 ||
      (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) ||
      (point >= 0x10000 && point <= 0x10ffff))) throw new TypeError('Invalid XML query text');
  }
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;').replace(/\r/g, '&#13;');
}

/** CardDAV's mandatory casemap collation produces candidates, not exact identities. */
export function hasExactContactUid(raw: string, uid: string): boolean {
  try {
    const { root } = parseDocument(raw, 'VCARD');
    if (root.children.length) throw new Error('Nested vCard components');
    const version = singleProperty(root, 'VERSION').value;
    if (version !== '3.0' && version !== '4.0') throw new Error('Unsupported vCard version');
    const identity = singleProperty(root, 'UID');
    const type = identity.parameters.get('VALUE');
    const uri = version === '4.0' && (type === undefined ||
      (type.length === 1 && type[0]?.toUpperCase() === 'URI'));
    if (uri) {
      const charset = identity.parameters.get('CHARSET');
      if (identity.parameters.has('ENCODING') ||
          (charset && (charset.length !== 1 || charset[0]?.toUpperCase() !== 'UTF-8'))) {
        throw new Error('Unsupported vCard UID encoding');
      }
    } else assertTextProperty(identity);
    const value = uri ? identity.value : decodeText(identity.value);
    if (!value.trim()) throw new Error('Empty UID');
    return value === uid;
  } catch {
    throw new DavProtocolError('Invalid addressbook resource identity');
  }
}

/** Explicit UID queries only: read-only identity projection, not business validation. */
export function hasExactUid(raw: string, component: DavComponent, uid: string): boolean {
  try {
    const document = parseDocument(raw, 'VCALENDAR');
    // Parse the whole document and validate every selected component's identity
    // before accepting a match. Do not interpret dates or other property values.
    const identities = document.root.children.filter((child) => child.name === component).map((child) => {
      const identity = singleProperty(child, 'UID');
      assertTextProperty(identity);
      const value = decodeText(identity.value);
      if (!value.trim()) throw new Error('Empty UID');
      return value;
    });
    return identities.includes(uid);
  } catch {
    // Shared parser errors must never expose resource text or underlying causes.
    throw new DavProtocolError('Invalid calendar resource identity');
  }
}
