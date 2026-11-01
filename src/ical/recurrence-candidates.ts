import type { Rule } from './recurrence-rule.js';
import { CandidateBudget, frequencies } from './recurrence-rule.js';

import { wallCoordinate as coordinate, utcFields as civil } from './time.js';
import type { CalendarTimeFields as Civil } from './time.js';

// UTC coordinates below are arithmetic on civil fields, never timezone resolution.
const dayMilliseconds = 86400000;
function midnight(year: number, month = 1, day = 1): number {
  return coordinate({ year, month, day, hour: 0, minute: 0, second: 0 });
}
function weekday(day: number): number { return new Date(day).getUTCDay(); }
function monthLength(year: number, month: number): number {
  return civil(midnight(year, month + 1, 1) - dayMilliseconds).day;
}
function weekOne(year: number, wkst: number): number {
  const fourth = midnight(year, 1, 4);
  return fourth - ((weekday(fourth) - wkst + 7) % 7) * dayMilliseconds;
}
function weekInfo(day: number, wkst: number): { year: number; week: number; total: number } {
  let year = civil(day).year;
  if (day < weekOne(year, wkst)) year--;
  else if (day >= weekOne(year + 1, wkst)) year++;
  return { year, week: Math.floor((day - weekOne(year, wkst)) / (7 * dayMilliseconds)) + 1,
    total: (weekOne(year + 1, wkst) - weekOne(year, wkst)) / (7 * dayMilliseconds) };
}
function numbered(values: number[], n: number, total: number): boolean {
  return values.some(value => value > 0 ? n === value : n === total + value + 1);
}
function matchesDay(day: number, period: Civil, anchor: Civil, rule: Rule): boolean {
  const fields = civil(day), length = monthLength(fields.year, fields.month);
  if (rule.month && !rule.month.includes(fields.month)) return false;
  if (rule.monthDay && !numbered(rule.monthDay, fields.day, length)) return false;
  if (rule.yearDay) {
    const year = rule.frequency === 'YEARLY' ? period.year : fields.year;
    if (fields.year !== year || !numbered(rule.yearDay, (day - midnight(year)) / dayMilliseconds + 1,
      (midnight(year + 1) - midnight(year)) / dayMilliseconds)) return false;
  }
  if (rule.weekNo) {
    const info = weekInfo(day, rule.weekStart);
    if (!numbered(rule.weekNo, info.week, info.total)) return false;
  }
  if (rule.weekday && !rule.weekday.some(({ day: wanted, ordinal }) => {
    if (weekday(day) !== wanted) return false;
    if (ordinal === null) return true;
    const inMonth = rule.frequency === 'MONTHLY' || !!rule.month;
    const first = inMonth ? midnight(fields.year, fields.month) : midnight(fields.year);
    const last = inMonth ? midnight(fields.year, fields.month + 1) : midnight(fields.year + 1);
    return ordinal > 0 ? Math.floor((day - first) / (7 * dayMilliseconds)) + 1 === ordinal :
      -(Math.floor((last - day - dayMilliseconds) / (7 * dayMilliseconds)) + 1) === ordinal;
  })) return false;
  if (rule.frequency === 'YEARLY') {
    if (!rule.yearDay && !rule.monthDay && !rule.weekday && !rule.weekNo) {
      if (fields.day !== anchor.day || (!rule.month && fields.month !== anchor.month)) return false;
    }
  }
  if (rule.frequency === 'MONTHLY' && !rule.monthDay && !rule.weekday && fields.day !== anchor.day) return false;
  if (rule.frequency === 'WEEKLY' && !rule.weekday && weekday(day) !== weekday(coordinate(anchor))) return false;
  return true;
}
export function firstPeriod(anchor: Civil, rule: Rule): number {
  let value = coordinate(anchor);
  const rank = frequencies.indexOf(rule.frequency);
  if (rank <= 3) value = midnight(anchor.year, anchor.month, anchor.day);
  if (rank === 0) return midnight(anchor.year);
  if (rank === 1) return midnight(anchor.year, anchor.month);
  if (rank === 2) return value - ((weekday(value) - rule.weekStart + 7) % 7) * dayMilliseconds;
  if (rank === 4) return value - anchor.minute * 60000 - anchor.second * 1000;
  if (rank === 5) return value - anchor.second * 1000;
  return value;
}
export function nextPeriod(value: number, rule: Rule): number {
  const p = civil(value);
  switch (rule.frequency) {
    case 'YEARLY': return midnight(p.year + rule.interval);
    case 'MONTHLY': return midnight(p.year, p.month + rule.interval);
    case 'WEEKLY': return value + rule.interval * 7 * dayMilliseconds;
    case 'DAILY': return value + rule.interval * dayMilliseconds;
    case 'HOURLY': return value + rule.interval * 3600000;
    case 'MINUTELY': return value + rule.interval * 60000;
    case 'SECONDLY': return value + rule.interval * 1000;
  }
}
export function periodCandidates(value: number, anchor: Civil, rule: Rule, budget: CandidateBudget): number[] {
  const period = civil(value), rank = frequencies.indexOf(rule.frequency);
  let first = midnight(period.year, period.month, period.day), last = first + dayMilliseconds;
  if (rank === 0) {
    // BYSETPOS is applied to this civil YEARLY cycle, not an ISO week-year.
    // Its first/last dates can belong to the previous/next numbered week-year.
    first = midnight(period.year);
    last = midnight(period.year + 1);
  } else if (rank === 1) last = midnight(period.year, period.month + 1);
  else if (rank === 2) last = first + 7 * dayMilliseconds;
  if (rank >= 4 && rule.hour && !rule.hour.includes(period.hour)) return [];
  if (rank >= 5 && rule.minute && !rule.minute.includes(period.minute)) return [];
  if (rank >= 6 && rule.second && !rule.second.includes(period.second)) return [];
  const hours = rank < 4 ? rule.hour ?? [anchor.hour] : [period.hour];
  const minutes = rank < 5 ? rule.minute ?? [anchor.minute] : [period.minute];
  const seconds = rank < 6 ? rule.second ?? [anchor.second] : [period.second];
  const candidates: number[] = [];
  for (let day = first; day < last; day += dayMilliseconds) {
    budget.spend();
    if (!matchesDay(day, period, anchor, rule)) continue;
    for (const hour of hours) for (const minute of minutes) for (const second of seconds) {
      budget.spend(); // Bound the product BEFORE adding or selecting BYSETPOS.
      // RFC 5545's non-leap-second implementation fallback is second 59.
      const candidate = day + hour * 3600000 + minute * 60000 + Math.min(second, 59) * 1000;
      if (candidates[candidates.length - 1] !== candidate) candidates.push(candidate);
    }
  }
  if (!rule.setPosition) return candidates;
  const selected = new Set<number>();
  for (const position of rule.setPosition) {
    budget.spend();
    const candidate = candidates[position > 0 ? position - 1 : candidates.length + position];
    if (candidate !== undefined) selected.add(candidate);
  }
  return [...selected].sort((a, b) => a - b);
}
