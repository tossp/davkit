import { foldLine, parsePropertyLine, properties } from '../content/index.js';
import type { Component, Document } from '../content/index.js';
import { propertyEdits } from '../content/edit.js';
import type { ContentEdit } from '../content/edit.js';
import { validatePropertySyntax } from './properties.js';
import { formatTimeAtInstant, parseCalendarTime, timeFromProperty } from './time.js';
import type { CalendarTime, CalendarTimeOptions } from './time.js';

/** Explicit source representation; UTC/zoned sources may convert to an existing UTC/TZID. */
export interface CalendarTimeInput extends CalendarTimeOptions {
  value: string;
}

/** A string uses the existing property's representation; null removes that property. */
export type CalendarTimeEdit = string | CalendarTimeInput | null;

export function calendarTimeEdits(
  document: Document, component: Component, name: string, input: CalendarTimeEdit,
): ContentEdit[] {
  const matches = properties(component, name);
  if (matches.length > 1) throw new Error(`Duplicate ${name} property`);
  const previous = matches[0];
  if (input === null) return propertyEdits(document, component, new Map([[name, []]]));
  if (!previous && typeof input === 'string') {
    throw new Error('A missing time property requires an explicit CalendarTimeInput');
  }
  const template = previous ? timeFromProperty(previous) : undefined;
  const source = typeof input === 'string'
    ? parseCalendarTime(input, {
      ...(template!.kind === 'date' ? { valueType: 'DATE' as const } : {}),
      ...(template!.tzid === null ? {} : { tzid: template!.tzid }),
    })
    : parseCalendarTime(input.value, input);
  if (source.unresolvedReason) throw new Error('Input calendar time is unresolved');
  if (typeof input === 'string' && previous?.value === input) return [];
  let value = source.value;
  if (template) {
    if (template.kind === 'date' || template.kind === 'floating') {
      if (source.kind !== template.kind) throw new Error('Cannot change DATE or floating representation');
    } else {
      if (source.epochMilliseconds === null) throw new Error('An explicit instant is required for UTC/TZID conversion');
      const converted = formatTimeAtInstant(source.epochMilliseconds, template.tzid ?? undefined);
      // A fold cannot encode which instant was selected using only a local TZID value.
      const roundTrip = parseCalendarTime(converted.value,
        template.tzid === null ? {} : { tzid: template.tzid });
      if (roundTrip.unresolvedReason) throw new Error('Converted calendar time is unresolved');
      value = converted.value;
    }
  }
  const prefix = previous?.prefix ?? name +
    (source.kind === 'date' ? ';VALUE=DATE' : source.tzid === null ? '' : `;TZID=${source.tzid}`);
  const line = `${prefix}:${value}`;
  const property = parsePropertyLine(line);
  validatePropertySyntax(property);
  const result: CalendarTime = timeFromProperty(property);
  if (result.unresolvedReason) throw new Error('Edited calendar time is unresolved');
  if (!previous) return propertyEdits(document, component, new Map([[name, [line]]]));
  if (previous.value === value) return [];
  return [{ start: previous.line.start, end: previous.line.end,
    text: foldLine(line, previous.line.ending || document.newline) + previous.line.ending }];
}
