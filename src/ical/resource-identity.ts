import { parseDocument, properties, singleProperty } from '../content/index.js';
import type { Component, Property } from '../content/index.js';
import { isCalendarKind } from './model.js';
import type { CalendarComponentKind } from './model.js';
import { identity, parameter, scalarText, validatePropertySyntax } from './properties.js';
import { timeFromProperty } from './time.js';

/**
 * Offline whole-resource identity/structure guard, not authorization or full
 * calendar validation. At least one matching master or detached instance is
 * required; every business component must have the requested kind and UID.
 *
 * RECURRENCE-ID comparison uses instants for resolvable UTC/zoned values and
 * nominal values for DATE, floating, or a single opaque custom TZID. Incomparable
 * clock domains and known DST gaps/folds are rejected rather than guessed.
 * Custom VTIMEZONE rules are not compiled. RANGE=THISANDFUTURE is accepted but
 * is not part of an instance's identity and cannot hide a duplicate instance.
 */
export function assertCalendarResourceIdentity(
  raw: string,
  expected: { kind: CalendarComponentKind; uid: string },
): void {
  if (!isCalendarKind(expected.kind) || typeof expected.uid !== 'string' || !expected.uid) {
    throw new TypeError('Expected a calendar component kind and nonempty UID');
  }
  const document = parseDocument(raw, 'VCALENDAR');
  const instances = new Set<string>();
  const timezones = new Set<string>();
  let clock: string | undefined;
  let count = 0;

  const visit = (component: Component, parent: Component | null): void => {
    if (parent === null) {
      // parseDocument already requires exactly one VCALENDAR root.
    } else if (parent === document.root) {
      if (isCalendarKind(component.name)) {
        const selected = identity(component);
        if (component.name !== expected.kind || selected.uid !== expected.uid) {
          throw new Error('Calendar resource contains a different component identity');
        }
        let key = 'master';
        if (selected.recurrence) {
          const recurrence = recurrenceIdentity(selected.recurrence);
          if (clock !== undefined && clock !== recurrence.clock) {
            throw new Error('Incomparable calendar recurrence identity clocks');
          }
          clock = recurrence.clock;
          key = recurrence.key;
        }
        if (instances.has(key)) throw new Error('Duplicate calendar component identity');
        instances.add(key);
        count++;
      } else if (component.name === 'VTIMEZONE') {
        const tzid = scalarText(singleProperty(component, 'TZID'));
        if (!tzid || timezones.has(tzid)) throw new Error('Empty or duplicate calendar timezone identity');
        timezones.add(tzid);
      } else {
        throw new Error('Unsupported calendar resource component');
      }
    } else if (parent.name === 'VTIMEZONE') {
      if (component.name !== 'STANDARD' && component.name !== 'DAYLIGHT') {
        throw new Error('Unsupported calendar timezone child component');
      }
    } else if (parent.name === 'VEVENT' || parent.name === 'VTODO') {
      if (component.name !== 'VALARM') throw new Error('Unsupported calendar business child component');
    } else {
      throw new Error('Unsupported nested calendar component');
    }

    // Identity properties cannot masquerade as a business component in shared
    // timezone data. Alarm/calendar metadata UIDs are independent of event UIDs.
    if (!isCalendarKind(component.name)) {
      if (properties(component, 'RECURRENCE-ID').length ||
          (['VTIMEZONE', 'STANDARD', 'DAYLIGHT'].includes(component.name) &&
            properties(component, 'UID').length)) {
        throw new Error('Misplaced calendar component identity');
      }
    }
    for (const child of component.children) visit(child, component);
  };

  visit(document.root, null);
  if (count === 0) throw new Error('Calendar resource has no matching business component');
}

export function recurrenceIdentity(property: Property): { clock: string; key: string } {
  validatePropertySyntax(property);
  // Legacy TEXT encodings have no defined interpretation for time identities.
  if (property.parameters.has('ENCODING') || property.parameters.has('CHARSET')) {
    throw new Error('Unsupported encoded calendar recurrence identity');
  }
  const range = parameter(property, 'RANGE');
  if (range !== undefined && range.toUpperCase() !== 'THISANDFUTURE') {
    throw new Error('Unsupported calendar recurrence identity RANGE');
  }
  const time = timeFromProperty(property);
  if (time.unresolvedReason !== null && time.unresolvedReason !== 'unknown-timezone') {
    throw new Error('Ambiguous or nonexistent calendar recurrence identity');
  }
  let clock: string = time.kind;
  if (time.epochMilliseconds !== null) clock = 'instant';
  else if (time.kind === 'zoned') clock = JSON.stringify(['zoned', time.tzid]);
  return {
    clock,
    key: JSON.stringify([clock, time.epochMilliseconds ?? time.value.toUpperCase()]),
  };
}
