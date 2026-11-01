import type { CalendarComponent, CalendarProperty } from './model.js';
import { addCalendarDuration, parseCalendarDuration } from './duration.js';
import type { CalendarDuration } from './duration.js';
import { calendarTimeFields, formatTimeAtInstant, parseCalendarTime, resolveCalendarTime,
  wallCoordinate } from './time.js';
import type { CalendarTime } from './time.js';
import { CandidateBudget, parseRule, recurrenceError } from './recurrence-rule.js';
import type { Rule } from './recurrence-rule.js';

export interface PreparedEvent {
  component: CalendarComponent;
  start: CalendarTime | null;
  identity: CalendarTime | null;
  duration: CalendarDuration;
  endTemplate: CalendarTime | null;
  rule: Rule | null;
  additions: CalendarTime[];
  exclusions: CalendarTime[];
  cancelled: boolean;
}
export function properties(component: CalendarComponent, name: string): CalendarProperty[] {
  return component.properties.filter(property => property.name === name);
}
export function singleProperty(component: CalendarComponent, name: string): CalendarProperty | undefined {
  const found = properties(component, name);
  if (found.length > 1) recurrenceError('duplicate event singleton property');
  return found[0];
}
export function propertyTime(property: CalendarProperty, value = property.rawValue): CalendarTime {
  const type = property.parameters.VALUE?.[0]?.toUpperCase();
  if ((property.parameters.VALUE?.length ?? 0) > 1 || (property.parameters.TZID?.length ?? 0) > 1 ||
      (type !== undefined && type !== 'DATE' && type !== 'DATE-TIME')) recurrenceError('invalid event time parameters');
  return parseCalendarTime(value, { ...(type === undefined ? {} : { valueType: type }),
    ...(property.parameters.TZID === undefined ? {} : { tzid: property.parameters.TZID[0]! }) });
}
function sameDateType(left: CalendarTime, right: CalendarTime): void {
  if ((left.kind === 'date') !== (right.kind === 'date')) recurrenceError('recurrence or end date type differs from DTSTART');
}
export function prepareEvent(component: CalendarComponent, zone: string, budget: CandidateBudget): PreparedEvent {
  budget.spend();
  if (properties(component, 'EXRULE').length) recurrenceError('EXRULE is unsupported');
  const startProp = singleProperty(component, 'DTSTART'), endProp = singleProperty(component, 'DTEND');
  const durationProp = singleProperty(component, 'DURATION'), identityProp = singleProperty(component, 'RECURRENCE-ID');
  const ruleProp = singleProperty(component, 'RRULE');
  if (identityProp?.parameters.RANGE !== undefined) recurrenceError('RECURRENCE-ID RANGE is unsupported');
  const start = startProp ? propertyTime(startProp) : null;
  const identity = identityProp ? propertyTime(identityProp) : null;
  if (start) resolveCalendarTime(start, zone);
  if (identity) resolveCalendarTime(identity, zone);
  if (start && identity) sameDateType(start, identity);
  const end = endProp ? propertyTime(endProp) : null;
  if (end) resolveCalendarTime(end, zone);
  if (durationProp && endProp) recurrenceError('DTEND and DURATION are mutually exclusive');
  let duration: CalendarDuration = { days: start?.kind === 'date' ? 1 : 0, seconds: 0 };
  if (durationProp) duration = parseCalendarDuration(durationProp.rawValue);
  if (duration.days < 0 || duration.seconds < 0 || (durationProp && duration.days === 0 && duration.seconds === 0)) recurrenceError('event duration must be positive');
  if (start?.kind === 'date' && duration.seconds !== 0) recurrenceError('DATE duration requires calendar days');
  if (end) {
    if (!start) recurrenceError('event DTEND requires DTSTART');
    sameDateType(start, end);
    const difference = resolveCalendarTime(end, zone) - resolveCalendarTime(start, zone);
    if (difference <= 0) recurrenceError('event end must follow start');
    duration = start.kind === 'date' ? { days: (wallCoordinate(calendarTimeFields(end)) - wallCoordinate(calendarTimeFields(start))) / 86400000, seconds: 0 } :
      { days: 0, seconds: difference / 1000 };
  }
  if (ruleProp && !start) recurrenceError('RRULE requires DTSTART');
  const rule = ruleProp && start ? parseRule(ruleProp.rawValue, start, zone, budget) : null;
  if (identity && (ruleProp || properties(component, 'RDATE').length || properties(component, 'EXDATE').length)) recurrenceError('detached instance cannot define a recurrence set');
  const lists = (name: string): CalendarTime[] => properties(component, name).flatMap(property => {
    if (property.rawValue.includes('/') || property.parameters.VALUE?.[0]?.toUpperCase() === 'PERIOD') recurrenceError('RDATE PERIOD is unsupported');
    return property.rawValue.split(',').map(value => {
      budget.spend();
      const time = propertyTime(property, value);
      resolveCalendarTime(time, zone);
      if (!start) recurrenceError('recurrence date requires DTSTART');
      sameDateType(start, time);
      return time;
    });
  });
  return { component, start, identity, duration, endTemplate: end, rule,
    additions: lists('RDATE'), exclusions: lists('EXDATE'), cancelled: component.status?.toUpperCase() === 'CANCELLED' };
}

/** Reformat a known instant without throwing away its established DST-fold choice. */
export function inOriginalShape(instant: number, template: CalendarTime, zone: string): CalendarTime {
  const formatted = formatTimeAtInstant(instant, template.tzid ?? (template.kind === 'utc' ? undefined : zone));
  if (template.kind === 'utc' || template.kind === 'zoned') return formatted;
  return { ...template, value: template.kind === 'date' ? formatted.value.slice(0, 8) : formatted.value,
    epochMilliseconds: null, unresolvedReason: null };
}
export function eventEnd(event: PreparedEvent, start: CalendarTime, zone: string): { end: CalendarTime; instant: number } {
  const startInstant = resolveCalendarTime(start, zone);
  // DATE/floating values require an explicit-zone arithmetic anchor. This keeps
  // P1D nominal while PT24H is elapsed seconds, including known fold endings.
  const anchor = start.kind === 'utc' || start.kind === 'zoned' ? start : formatTimeAtInstant(startInstant, zone);
  const computed = addCalendarDuration(anchor, event.duration);
  const instant = resolveCalendarTime(computed, zone);
  const template = event.endTemplate ?? start;
  return { end: inOriginalShape(instant, template, zone), instant };
}

export function validateIdentityType(identity: CalendarTime, start: CalendarTime): void {
  sameDateType(identity, start);
}
