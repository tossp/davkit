import { decodeText, parseDocument } from '../content/index.js';
import type { Component, Document, Property } from '../content/index.js';
import { identity, isText } from './properties.js';

export type CalendarComponentKind = 'VEVENT' | 'VTODO' | 'VJOURNAL';

export interface CalendarProperty {
  name: string;
  group: string | null;
  parameters: Record<string, string[]>;
  rawValue: string;
  value: string;
  raw: string;
}

export interface CalendarAlarm {
  raw: string;
  properties: CalendarProperty[];
}

export interface CalendarComponent {
  kind: CalendarComponentKind;
  uid: string;
  /** Complete unfolded logical line, retaining VALUE/TZID/RANGE parameters. */
  recurrenceId: string | null;
  summary: string | null;
  description: string | null;
  location: string | null;
  status: string | null;
  properties: CalendarProperty[];
  alarms: CalendarAlarm[];
  raw: string;
}

export interface CalendarResource {
  raw: string;
  properties: CalendarProperty[];
  components: CalendarComponent[];
  timezones: string[];
}

export function isCalendarKind(value: string): value is CalendarComponentKind {
  return value === 'VEVENT' || value === 'VTODO' || value === 'VJOURNAL';
}

export function componentRaw(document: Document, component: Component): string {
  return document.raw.slice(component.begin.start, component.end.end);
}

function describeProperty(document: Document, property: Property): CalendarProperty {
  const identifier = property.prefix.split(';', 1)[0]!;
  const dot = identifier.indexOf('.');
  return {
    name: property.name,
    group: dot < 0 ? null : identifier.slice(0, dot),
    // Parameter lists have been split by the shared parser; RFC 6868 decoding is separate.
    parameters: Object.fromEntries([...property.parameters].map(([name, values]) => [name,
      values.map(value => value.replace(/\^(\^|n|')/g, (_, escaped: string) =>
        escaped === 'n' ? '\n' : escaped === "'" ? '"' : '^'))])),
    rawValue: property.value,
    value: isText(property) ? decodeText(property.value) : property.value,
    raw: document.raw.slice(property.line.start, property.line.end),
  };
}

/** Read framing and identity, independently of invalid business dates or statuses. */
export function parseCalendar(raw: string): CalendarResource {
  const document = parseDocument(raw, 'VCALENDAR');
  const describe = (property: Property): CalendarProperty => describeProperty(document, property);
  const components: CalendarComponent[] = [];
  for (const component of document.root.children) {
    if (!isCalendarKind(component.name)) continue;
    const { uid, recurrence } = identity(component);
    const text = (name: string): string | null => {
      const property = component.properties.find(candidate => candidate.name === name);
      return property ? describe(property).value : null;
    };
    components.push({
      kind: component.name, uid, recurrenceId: recurrence?.line.text ?? null,
      summary: text('SUMMARY'), description: text('DESCRIPTION'),
      location: text('LOCATION'), status: text('STATUS'),
      properties: component.properties.map(describe),
      alarms: component.children.filter(child => child.name === 'VALARM').map(alarm => ({
        raw: componentRaw(document, alarm), properties: alarm.properties.map(describe),
      })),
      raw: componentRaw(document, component),
    });
  }
  return {
    raw, properties: document.root.properties.map(describe), components,
    timezones: document.root.children.filter(child => child.name === 'VTIMEZONE')
      .map(component => componentRaw(document, component)),
  };
}
