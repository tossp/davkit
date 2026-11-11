import {
  calendarTimeFields, formatTimeAtInstant, timeFromFields, utcFields, wallCoordinate,
} from './time.js';
import type { CalendarTime } from './time.js';

export interface CalendarDuration {
  days: number;
  seconds: number;
}

/** 语法已确认，但本机数值表示不足；旧解析入口仍抛错。 */
export class CalendarDurationMagnitudeError extends Error {}

export function parseCalendarDuration(value: string): CalendarDuration {
  const match = /^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/.exec(value);
  if (!match || !match.slice(2).some(part => part !== undefined) ||
    (value.includes('T') && !match.slice(4).some(part => part !== undefined))) {
    throw new Error('Invalid calendar duration');
  }
  const sign = match[1] === '-' ? -1 : 1;
  const days = sign * (Number(match[2] ?? 0) * 7 + Number(match[3] ?? 0));
  const seconds = sign * (Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0));
  if (!Number.isSafeInteger(days) || !Number.isSafeInteger(seconds)) throw new CalendarDurationMagnitudeError('Calendar duration is too large');
  return { days: days === 0 ? 0 : days, seconds: seconds === 0 ? 0 : seconds };
}

/** Nominal days first, then exact seconds; floating values stay wall-clock values. */
export function addCalendarDuration(start: CalendarTime, duration: CalendarDuration): CalendarTime {
  if (start.unresolvedReason !== null) throw new Error('Cannot add a duration to an unresolved calendar time');
  if (start.kind === 'date' && duration.seconds !== 0) throw new Error('DATE duration must use whole calendar days');
  let result = start;
  if (duration.days !== 0) {
    const shifted = wallCoordinate(calendarTimeFields(start)) + duration.days * 86_400_000;
    result = timeFromFields(utcFields(shifted), start);
    if (result.unresolvedReason !== null) throw new Error('Calendar duration ends at an unresolved local time');
  }
  if (duration.seconds === 0) return result;
  if (result.kind === 'floating') {
    return timeFromFields(utcFields(wallCoordinate(calendarTimeFields(result)) + duration.seconds * 1000), result);
  }
  return formatTimeAtInstant(result.epochMilliseconds! + duration.seconds * 1000, result.tzid ?? undefined);
}
