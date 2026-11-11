import { parseDocument, properties } from '../content/index.js';
import type { Component, Property } from '../content/index.js';
import { parseCalendarDuration } from './duration.js';
import { isCalendarKind } from './model.js';
import { identity, isText, parameter, scalarText, validatePropertySyntax } from './properties.js';
import { calendarTimeFields, timeFromProperty, wallCoordinate } from './time.js';
import type { CalendarTime } from './time.js';

const statuses: Record<string, readonly string[]> = {
  VEVENT: ['TENTATIVE', 'CONFIRMED', 'CANCELLED'],
  VTODO: ['NEEDS-ACTION', 'COMPLETED', 'IN-PROCESS', 'CANCELLED'],
  VJOURNAL: ['DRAFT', 'FINAL', 'CANCELLED'],
};

function optional(component: Component, name: string): Property | undefined {
  const values = properties(component, name);
  if (values.length > 1) throw new Error(`Duplicate ${name} property`);
  return values[0];
}

function typedValue(property: Property, type: string): void {
  const declared = parameter(property, 'VALUE');
  if (declared && declared.toUpperCase() !== type) {
    throw new Error(`Invalid VALUE type on ${property.name}`);
  }
}

function integer(property: Property, min: number, max: number): void {
  typedValue(property, 'INTEGER');
  if (!/^[+-]?\d+$/.test(property.value)) throw new Error(`Invalid ${property.name} integer`);
  const value = Number(property.value);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${property.name} out of range`);
  }
}

function time(component: Component, name: string): CalendarTime | undefined {
  const property = optional(component, name);
  return property ? timeFromProperty(property) : undefined;
}

/** Compare only an explicit instant or compatible local wall-clock representations. */
export function compareTime(start: CalendarTime, end: CalendarTime): number {
  if ((start.kind === 'date') !== (end.kind === 'date')) {
    throw new Error('Start and end must have matching DATE/DATE-TIME value types');
  }
  if (start.epochMilliseconds !== null && end.epochMilliseconds !== null) {
    return end.epochMilliseconds - start.epochMilliseconds;
  }
  if (start.kind !== end.kind || start.tzid !== end.tzid) {
    throw new Error('Cannot compare incompatible unresolved calendar times');
  }
  return wallCoordinate(calendarTimeFields(end)) - wallCoordinate(calendarTimeFields(start));
}

function validateDuration(component: Component, start: CalendarTime | undefined): void {
  const property = optional(component, 'DURATION');
  if (!property) return;
  typedValue(property, 'DURATION');
  if (!start) throw new Error('DURATION requires DTSTART');
  const duration = parseCalendarDuration(property.value);
  if (duration.days < 0 || duration.seconds < 0 || (!duration.days && !duration.seconds)) {
    throw new Error('Component DURATION must be positive');
  }
  if (start.kind === 'date' && duration.seconds !== 0) {
    throw new Error('DATE DTSTART requires a whole-day DURATION');
  }
}

function validateComponent(component: Component): void {
  identity(component);
  if (!optional(component, 'DTSTAMP')) throw new Error(`${component.name} requires DTSTAMP`);
  for (const property of component.properties) {
    validatePropertySyntax(property);
    if (isText(property) || ['SUMMARY', 'DESCRIPTION', 'LOCATION', 'STATUS'].includes(property.name)) {
      scalarText(property);
    }
  }
  // These are singleton business fields. DESCRIPTION is multi-valued in VJOURNAL.
  for (const name of ['SUMMARY', 'LOCATION', 'STATUS', 'DTSTAMP', 'LAST-MODIFIED',
    'CREATED', 'SEQUENCE', 'PRIORITY', 'PERCENT-COMPLETE', 'COMPLETED']) optional(component, name);
  if (component.name !== 'VJOURNAL') optional(component, 'DESCRIPTION');
  const start = time(component, 'DTSTART');
  const end = time(component, 'DTEND');
  const due = time(component, 'DUE');
  const duration = optional(component, 'DURATION');
  const recurrence = optional(component, 'RECURRENCE-ID');
  if (recurrence) timeFromProperty(recurrence);
  for (const name of ['DTSTAMP', 'CREATED', 'LAST-MODIFIED', 'COMPLETED']) {
    const value = time(component, name);
    if (value && value.kind !== 'utc') throw new Error(`${name} must be UTC DATE-TIME`);
  }
  const status = optional(component, 'STATUS');
  if (status) {
    typedValue(status, 'TEXT');
    if (!statuses[component.name]?.includes(status.value.toUpperCase())) {
      throw new Error(`Invalid ${component.name} STATUS`);
    }
  }
  const priority = optional(component, 'PRIORITY');
  if (priority) integer(priority, 0, 9);
  const percent = optional(component, 'PERCENT-COMPLETE');
  if (percent) integer(percent, 0, 100);
  const sequence = optional(component, 'SEQUENCE');
  if (sequence) integer(sequence, 0, Number.MAX_SAFE_INTEGER);
  if (component.name === 'VEVENT') {
    if (!start) throw new Error('VEVENT requires DTSTART');
    if (due) throw new Error('VEVENT does not support DUE');
    if (end && duration) throw new Error('DTEND and DURATION are mutually exclusive');
    if (end && compareTime(start, end) <= 0) throw new Error('DTEND must follow DTSTART');
    validateDuration(component, start);
  } else if (component.name === 'VTODO') {
    if (end) throw new Error('VTODO does not support DTEND');
    if (due && duration) throw new Error('DUE and DURATION are mutually exclusive');
    if (start && due && compareTime(start, due) <= 0) throw new Error('DUE must follow DTSTART');
    validateDuration(component, start);
  } else if (end || due || duration) {
    throw new Error('VJOURNAL does not support DTEND, DUE or DURATION');
  }
  if (component.name !== 'VJOURNAL') {
    const endName = component.name === 'VEVENT' ? 'DTEND' : 'DUE';
    const hasEnd = (component.name === 'VEVENT' ? end : due) || (start && duration);
    for (const alarm of component.children.filter(child => child.name === 'VALARM')) {
      // Check known relative triggers without reinterpreting opaque stored alarms.
      for (const trigger of properties(alarm, 'TRIGGER')) {
        if ((parameter(trigger, 'VALUE')?.toUpperCase() ?? 'DURATION') !== 'DURATION') continue;
        const related = parameter(trigger, 'RELATED')?.toUpperCase() ?? 'START';
        if (related === 'START' && !start) {
          throw new Error('Relative START TRIGGER requires DTSTART');
        }
        if (related === 'END' && !hasEnd) {
          throw new Error(`Relative END TRIGGER requires ${endName} or DTSTART with DURATION`);
        }
      }
    }
  }
}

/** Validate supported business fields on the final whole resource, permitting explicit repair. */
export function validateCalendarWrite(raw: string): void {
  const document = parseDocument(raw, 'VCALENDAR');
  for (const component of document.root.children) {
    if (isCalendarKind(component.name)) validateComponent(component);
  }
}
