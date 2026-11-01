// Behavior adapted from dav-mcp c57f624 (MIT); full attribution in THIRD_PARTY_NOTICES.md.
import { parseCalendar } from './model.js';
import type { CalendarComponent } from './model.js';
import { parseCalendarTime, resolveCalendarTime } from './time.js';
import type { CalendarTime } from './time.js';
import { CandidateBudget, ruleOccurrences } from './recurrence.js';
import { RecurrenceError, recurrenceError } from './recurrence-rule.js';
import { eventEnd, validateIdentityType, prepareEvent } from './recurrence-event.js';
import type { PreparedEvent } from './recurrence-event.js';

export interface EventOccurrence {
  uid: string;
  recurrenceId: string;
  start: CalendarTime;
  end: CalendarTime;
  startInstant: number;
  endInstant: number;
  component: CalendarComponent;
}
export interface ExpandEventsOptions {
  start: string;
  end: string;
  timeZone: string;
  maxCandidates?: number;
}
function windowInstant(value: string): number {
  if (!/^\d{8}T\d{6}Z$/.test(value)) recurrenceError('expansion window requires UTC basic times');
  return resolveCalendarTime(parseCalendarTime(value), 'UTC');
}

/** Resource-local, bounded VEVENT expansion. Never returns truncated results. */
export function expandEvents(raw: string, options: ExpandEventsOptions): EventOccurrence[] {
  try {
    const low = windowInstant(options.start), high = windowInstant(options.end);
    if (low >= high) recurrenceError('invalid expansion window');
    if (!options.timeZone) recurrenceError('expansion requires explicit time zone');
    // Validate the explicit interpretation zone even for an all-UTC resource.
    try { new Intl.DateTimeFormat('en-US', { timeZone: options.timeZone }); }
    catch { recurrenceError('unknown expansion time zone'); }
    const budget = new CandidateBudget(options.maxCandidates);
    const groups = new Map<string, PreparedEvent[]>();
    for (const component of parseCalendar(raw).components) {
      if (component.kind !== 'VEVENT') continue;
      const event = prepareEvent(component, options.timeZone, budget);
      const group = groups.get(component.uid) ?? [];
      group.push(event);
      groups.set(component.uid, group);
    }
    const result: EventOccurrence[] = [];
    for (const group of groups.values()) {
      for (const occurrence of expandGroup(group, low, high, options.timeZone, budget)) result.push(occurrence);
    }
    return result.sort((left, right) => left.startInstant - right.startInstant);
  } catch (error) {
    if (error instanceof RecurrenceError) throw error;
    // Neither parser errors nor invalid time/rule values may leak source data.
    throw new RecurrenceError('ical: invalid or unresolved calendar data for expansion');
  }
}
function expandGroup(group: PreparedEvent[], low: number, high: number, zone: string,
  budget: CandidateBudget): EventOccurrence[] {
  const masters = group.filter(event => event.identity === null);
  if (masters.length > 1) recurrenceError('duplicate event master identity');
  const master = masters[0];
  const overrides = new Map<number, PreparedEvent>();
  for (const event of group) {
    if (!event.identity) continue;
    if (master?.start) validateIdentityType(event.identity, master.start);
    const key = resolveCalendarTime(event.identity, zone);
    if (overrides.has(key)) recurrenceError('duplicate detached recurrence identity');
    overrides.set(key, event);
  }
  if (master?.cancelled) return [];
  const result: EventOccurrence[] = [];
  const add = (event: PreparedEvent, start: CalendarTime, identity: string): void => {
    budget.spend();
    const startInstant = resolveCalendarTime(start, zone);
    const { end, instant: endInstant } = eventEnd(event, start, zone);
    if (endInstant < startInstant) recurrenceError('event end precedes start');
    if (startInstant >= high || (endInstant === startInstant ? startInstant < low : endInstant <= low)) return;
    result.push({ uid: event.component.uid, recurrenceId: identity, start, end, startInstant, endInstant, component: event.component });
  };
  // Emit detached instances independently of original position or EXDATE. Go's
  // stored-detached behavior also returns these when the master is absent.
  for (const event of overrides.values()) {
    if (event.cancelled) continue;
    if (!event.start) recurrenceError('event requires DTSTART');
    add(event, event.start, event.identity!.value);
  }
  if (!master) return result;
  if (!master.start) recurrenceError('event requires DTSTART');
  const excluded = new Set(master.exclusions.map(time => resolveCalendarTime(time, zone)));
  const seen = new Set<number>();
  const consider = (time: CalendarTime): void => {
    budget.spend();
    const instant = resolveCalendarTime(time, zone);
    if (seen.has(instant)) return;
    seen.add(instant);
    if (overrides.has(instant) || excluded.has(instant)) return;
    add(master, time, time.value);
  };
  consider(master.start);
  for (const time of master.additions) consider(time);
  if (master.rule) {
    for (const time of ruleOccurrences(master.rule, master.start, high, zone, budget)) consider(time);
  }
  return result;
}
