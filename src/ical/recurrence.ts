import { calendarTimeFields, formatTimeAtInstant, resolveCalendarTime, timeFromFields, utcFields, wallCoordinate } from './time.js';
import type { CalendarTime } from './time.js';
import { firstPeriod, nextPeriod, periodCandidates } from './recurrence-candidates.js';
import { CandidateBudget, recurrenceError } from './recurrence-rule.js';
import type { Rule } from './recurrence-rule.js';

export { CandidateBudget } from './recurrence-rule.js';

/** Generate RRULE results only. DTSTART is independently unioned by expandEvents. */
export function* ruleOccurrences(rule: Rule, start: CalendarTime, high: number, zone: string,
  budget: CandidateBudget): Generator<CalendarTime> {
  if (rule.until !== null) high = Math.min(high, rule.until + 1000);
  const anchor = calendarTimeFields(start), startWall = wallCoordinate(anchor);
  const localZone = start.kind === 'utc' ? undefined : start.tzid ?? zone;
  const highTime = formatTimeAtInstant(high, localZone), highFields = calendarTimeFields(highTime);
  // A UTC window edge may itself lie in the repeated hour. Do not let its
  // earlier wall coordinate hide an ambiguous RRULE candidate before that edge.
  const edgeInFold = localZone !== undefined && timeFromFields(highFields, highTime).unresolvedReason === 'ambiguous-local-time';
  const highWall = wallCoordinate(highFields) + (edgeInFold ? 86400000 : 0);
  let period = firstPeriod(anchor, rule), count = 0;
  while (period < highWall) {
    budget.spend(); // Includes cycles whose BY* filters produce no candidates.
    if (!Number.isFinite(period)) recurrenceError('recurrence exceeds supported calendar range');
    for (const candidate of periodCandidates(period, anchor, rule, budget)) {
      if (candidate < startWall) continue;
      if (candidate >= highWall) return;
      const fields = utcFields(candidate);
      if (fields.year < 1 || fields.year > 9999) continue;
      const time = timeFromFields(fields, start);
      const instant = resolveCalendarTime(time, zone);
      if (rule.until !== null && instant > rule.until) return;
      if (instant >= high) return;
      count++;
      yield time;
      if (rule.count !== null && count >= rule.count) return;
    }
    const next = nextPeriod(period, rule);
    if (next <= period) recurrenceError('recurrence period does not advance');
    period = next;
  }
}
