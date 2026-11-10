import { randomUUID } from 'node:crypto';
import {
  assertTextProperty, decodeText, escapeText, foldLine, parseDocument,
  parsePropertyLine, properties,
} from '../content/index.js';
import type { Component, Document, Property } from '../content/index.js';
import { applyEdits, propertyEdits } from '../content/edit.js';
import type { ContentEdit } from '../content/edit.js';
import { alarmEdits, alarmText } from './alarms.js';
import { isCalendarKind } from './model.js';
import type { CalendarComponentKind } from './model.js';
import { identity, propertyGroups, removalName } from './properties.js';
import { validateCalendarWrite } from './validation.js';
import { calendarTimeEdits } from './time-edit.js';
import type { CalendarTimeEdit } from './time-edit.js';

export interface BuildCalendarComponentOptions {
  kind: CalendarComponentKind;
  uid?: string;
  summary?: string;
  properties?: string[];
  alarms?: string[];
}

export interface CalendarComponentSelector {
  kind: CalendarComponentKind;
  uid: string;
  recurrenceId?: string;
}

export interface CalendarComponentEdit {
  summary?: string | null;
  description?: string | null;
  location?: string | null;
  status?: string | null;
  /** DTSTART, including the date of a VJOURNAL. Strings retain the existing time form. */
  start?: CalendarTimeEdit;
  /** VEVENT DTEND. */
  end?: CalendarTimeEdit;
  /** VTODO DUE. */
  due?: CalendarTimeEdit;
  properties?: string[];
  removeProperties?: string[];
  alarms?: string[];
}

/** Build one standalone component with explicit logical properties and validated business fields. */
export function buildCalendarComponent(options: BuildCalendarComponentOptions): string {
  if (!isCalendarKind(options.kind)) throw new Error('Unsupported calendar component kind');
  const groups = propertyGroups(options.properties ?? []);
  if (options.summary !== undefined && groups.has('SUMMARY')) {
    throw new Error('summary and properties conflict for SUMMARY');
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//davkit//EN', `BEGIN:${options.kind}`,
    `UID:${escapeText(options.uid ?? randomUUID())}`,
    ...(groups.has('DTSTAMP') ? [] : [`DTSTAMP:${stamp}`]),
    ...(options.summary === undefined ? [] : [`SUMMARY:${escapeText(options.summary)}`]),
    ...(options.properties ?? []),
  ];
  const raw = lines.map(line => foldLine(line, '\r\n') + '\r\n').join('') +
    alarmText(options.kind, options.alarms ?? [], '\r\n') +
    `END:${options.kind}\r\nEND:VCALENDAR\r\n`;
  validateCalendarWrite(raw);
  return raw;
}

function select(document: Document, selector: CalendarComponentSelector): Component {
  if (!isCalendarKind(selector.kind) || !selector.uid) throw new Error('Invalid component selector');
  let full: Property | undefined;
  if (selector.recurrenceId !== undefined && /[;:]/.test(selector.recurrenceId)) {
    full = parsePropertyLine(selector.recurrenceId);
    if (full.name !== 'RECURRENCE-ID') throw new Error('Expected a RECURRENCE-ID selector');
  }
  const matches = document.root.children.filter(component => {
    if (component.name !== selector.kind) return false;
    const { uid, recurrence } = identity(component);
    if (uid !== selector.uid) return false;
    return selector.recurrenceId === undefined ? recurrence === null : recurrence !== null &&
      (full ? recurrence.line.text === full.line.text : recurrence.value === selector.recurrenceId);
  });
  const component = matches[0];
  if (matches.length !== 1 || !component) throw new Error('Expected exactly one matching calendar component');
  const recurrence = identity(component).recurrence;
  if (recurrence?.parameters.has('RANGE')) throw new Error('RANGE edits are not supported');
  return component;
}

function unchanged(component: Component, name: string, lines: readonly string[]): boolean {
  const existing = properties(component, name);
  return existing.length === lines.length && existing.every((property, i) => property.line.text === lines[i]);
}

function scalarEdit(
  document: Document, component: Component, name: string, value: string,
): ContentEdit[] {
  const first = properties(component, name)[0];
  const escaped = escapeText(value);
  if (!first) return propertyEdits(document, component, new Map([[name, [`${name}:${escaped}`]]]));
  assertTextProperty(first);
  if (decodeText(first.value) === value) return [];
  return [{
    start: first.line.start, end: first.line.end,
    text: foldLine(`${first.prefix}:${escaped}`, first.line.ending || document.newline) + first.line.ending,
  }];
}

/** Edit only the selected identity; preserve unselected components and opaque nested content. */
export function updateCalendarComponent(
  raw: string, selector: CalendarComponentSelector, edit: CalendarComponentEdit,
): string {
  const document = parseDocument(raw, 'VCALENDAR');
  const component = select(document, selector);
  const groups = propertyGroups(edit.properties ?? []);
  const scalars: [string, string | null | undefined][] = [
    ['SUMMARY', edit.summary], ['DESCRIPTION', edit.description],
    ['LOCATION', edit.location], ['STATUS', edit.status],
  ];
  const changedScalars = new Map(scalars.filter((entry): entry is [string, string | null] =>
    entry[1] !== undefined));
  const times: [string, CalendarTimeEdit | undefined][] = [
    ['DTSTART', edit.start], ['DTEND', edit.end], ['DUE', edit.due],
  ];
  const changedTimes = new Map(times.filter((entry): entry is [string, CalendarTimeEdit] =>
    entry[1] !== undefined));
  if ((edit.end !== undefined && selector.kind !== 'VEVENT') ||
      (edit.due !== undefined && selector.kind !== 'VTODO')) {
    throw new Error('Time field is not supported for this component kind');
  }
  for (const name of [...changedScalars.keys(), ...changedTimes.keys()]) {
    if (groups.has(name)) throw new Error(`Scalar and complete property conflict for ${name}`);
  }
  for (const input of edit.removeProperties ?? []) {
    const name = removalName(input);
    if (groups.get(name)?.length || changedScalars.has(name) || changedTimes.has(name)) {
      throw new Error(`Remove and set conflict for ${name}`);
    }
    groups.set(name, []);
  }
  for (const [name, value] of changedScalars) {
    if (value === null) groups.set(name, []);
  }
  for (const [name, lines] of groups) {
    if (unchanged(component, name, lines)) groups.delete(name);
  }
  const edits = propertyEdits(document, component, groups);
  for (const [name, value] of changedScalars) {
    if (value !== null) edits.push(...scalarEdit(document, component, name, value));
  }
  for (const [name, input] of changedTimes) {
    edits.push(...calendarTimeEdits(document, component, name, input));
  }
  if (edit.alarms !== undefined) {
    const previous = component.children.filter(child => child.name === 'VALARM')
      .map(alarm => raw.slice(alarm.begin.start, alarm.end.end)).join('');
    const replacement = alarmText(selector.kind, edit.alarms, document.newline);
    if (previous !== replacement) edits.push(...alarmEdits(document, component, selector.kind, edit.alarms));
  }
  if (!edits.length) return raw;
  // Coalesce coincident insertions before applying the shared offset editor once.
  const combined: ContentEdit[] = [];
  for (const edit of edits) {
    const insertion = edit.start === edit.end && combined.find(previous =>
      previous.start === edit.start && previous.end === edit.end);
    if (insertion) insertion.text += edit.text;
    else combined.push({ ...edit });
  }
  const result = applyEdits(raw, combined);
  validateCalendarWrite(result);
  return result;
}
