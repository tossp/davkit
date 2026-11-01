// Recurrence behavior reference: dav-mcp c57f624 (MIT); see THIRD_PARTY_NOTICES.md.
import { parseCalendarTime, resolveCalendarTime } from './time.js';
import type { CalendarTime } from './time.js';

export const frequencies = ['YEARLY', 'MONTHLY', 'WEEKLY', 'DAILY', 'HOURLY', 'MINUTELY', 'SECONDLY'] as const;
export type Frequency = typeof frequencies[number];
export interface Weekday { day: number; ordinal: number | null }
export interface Rule {
  frequency: Frequency;
  interval: number;
  count: number | null;
  until: number | null;
  weekStart: number;
  month?: number[];
  monthDay?: number[];
  yearDay?: number[];
  weekNo?: number[];
  weekday?: Weekday[];
  hour?: number[];
  minute?: number[];
  second?: number[];
  setPosition?: number[];
}

export class RecurrenceError extends Error {}
export function recurrenceError(message: string): never { throw new RecurrenceError(`ical: ${message}`); }
export class CandidateBudget {
  private remaining: number;
  constructor(limit = 100000) {
    if (!Number.isSafeInteger(limit) || limit <= 0) recurrenceError('invalid recurrence candidate budget');
    this.remaining = limit;
  }
  spend(): void {
    if (--this.remaining < 0) recurrenceError('recurrence expansion exceeds candidate budget');
  }
}
const weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const numericParts = {
  BYMONTH: ['month', 1, 12, false], BYMONTHDAY: ['monthDay', 1, 31, true],
  BYYEARDAY: ['yearDay', 1, 366, true], BYWEEKNO: ['weekNo', 1, 53, true],
  BYHOUR: ['hour', 0, 23, false], BYMINUTE: ['minute', 0, 59, false],
  BYSECOND: ['second', 0, 60, false], BYSETPOS: ['setPosition', 1, 366, true],
} as const;

function positive(value: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n <= 0) recurrenceError('invalid recurrence count or interval');
  return n;
}
export function parseRule(raw: string, start: CalendarTime, zone: string, budget: CandidateBudget): Rule {
  const parts = new Map<string, string>();
  for (const part of raw.toUpperCase().split(';')) {
    budget.spend();
    const pair = part.split('=');
    const key = pair[0]!, value = pair[1];
    if (pair.length !== 2 || !value || parts.has(key)) recurrenceError('invalid recurrence rule');
    parts.set(key, value);
  }
  const frequency = parts.get('FREQ') as Frequency;
  if (!frequencies.includes(frequency)) recurrenceError('invalid recurrence frequency');
  const rule: Rule = { frequency, interval: 1, count: null, until: null, weekStart: 1 };
  for (const [key, value] of parts) {
    if (key === 'FREQ') continue;
    if (key === 'COUNT') { rule.count = positive(value); continue; }
    if (key === 'INTERVAL') { rule.interval = positive(value); continue; }
    if (key === 'WKST') {
      rule.weekStart = weekdays.indexOf(value);
      if (rule.weekStart < 0) recurrenceError('invalid recurrence week start');
      continue;
    }
    if (key === 'UNTIL') {
      const until = parseCalendarTime(value, start.kind === 'date' ? { valueType: 'DATE' } : {});
      const expected = start.kind === 'zoned' ? 'utc' : start.kind;
      if (until.kind !== expected) recurrenceError('recurrence UNTIL type differs from DTSTART');
      rule.until = resolveCalendarTime(until, zone);
      continue;
    }
    if (key === 'BYDAY') {
      rule.weekday = [];
      for (const item of value.split(',')) {
        budget.spend();
        const match = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(item);
        if (!match) recurrenceError('invalid recurrence weekday');
        const ordinal = match[1] === undefined ? null : Number(match[1]);
        if (ordinal !== null && (!Number.isInteger(ordinal) || ordinal === 0 || Math.abs(ordinal) > 53)) recurrenceError('invalid recurrence weekday ordinal');
        if (!rule.weekday.some(d => d.day === weekdays.indexOf(match[2]!) && d.ordinal === ordinal)) {
          rule.weekday.push({ day: weekdays.indexOf(match[2]!), ordinal });
        }
      }
      continue;
    }
    const spec = numericParts[key as keyof typeof numericParts];
    if (!spec) recurrenceError('unsupported recurrence rule part');
    const [field, min, max, signed] = spec;
    const numbers: number[] = [];
    for (const item of value.split(',')) {
      budget.spend();
      const n = Number(item), magnitude = signed ? Math.abs(n) : n;
      if (!(signed ? /^[+-]?\d+$/ : /^\d+$/).test(item) || !Number.isInteger(n) || magnitude < min || magnitude > max) recurrenceError('invalid recurrence selector');
      // Node has no leap-second timeline; RFC 5545 permits treating 60 as 59.
      const normalized = field === 'second' ? Math.min(n, 59) : n;
      if (!numbers.includes(normalized)) numbers.push(normalized);
    }
    rule[field] = numbers.sort((a, b) => a - b);
  }
  if (rule.count !== null && rule.until !== null) recurrenceError('COUNT and UNTIL are mutually exclusive');
  if (rule.weekNo && frequency !== 'YEARLY') recurrenceError('BYWEEKNO requires YEARLY');
  if (rule.yearDay && ['DAILY', 'WEEKLY', 'MONTHLY'].includes(frequency)) recurrenceError('invalid BYYEARDAY frequency');
  if (rule.monthDay && frequency === 'WEEKLY') recurrenceError('BYMONTHDAY cannot be used with WEEKLY');
  if (rule.weekday?.some(d => d.ordinal !== null) &&
      (!['MONTHLY', 'YEARLY'].includes(frequency) || rule.weekNo)) recurrenceError('invalid ordinal BYDAY combination');
  if (rule.setPosition && ![rule.month, rule.monthDay, rule.yearDay, rule.weekNo, rule.weekday, rule.hour, rule.minute, rule.second].some(Boolean)) recurrenceError('BYSETPOS requires another selector');
  if (start.kind === 'date' && (rule.hour || rule.minute || rule.second || frequencies.indexOf(frequency) > 3)) recurrenceError('DATE recurrence cannot have time selectors or subdaily frequency');
  return rule;
}
