import type { Property } from '../content/index.js';

export interface CalendarTime {
  value: string;
  kind: 'date' | 'floating' | 'utc' | 'zoned';
  tzid: string | null;
  epochMilliseconds: number | null;
  unresolvedReason: 'unknown-timezone' | 'nonexistent-local-time' | 'ambiguous-local-time' | null;
}

export interface CalendarTimeOptions {
  valueType?: 'DATE' | 'DATE-TIME';
  tzid?: string;
}

export interface CalendarTimeFields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function parseCalendarTime(value: string, options: CalendarTimeOptions = {}): CalendarTime {
  if (options.valueType !== undefined && !['DATE', 'DATE-TIME'].includes(options.valueType)) {
    throw new TypeError('Unsupported calendar time value type');
  }
  if (options.tzid === '') throw new TypeError('TZID must not be empty');
  const dateOnly = options.valueType === 'DATE';
  const match = (dateOnly ? /^(\d{4})(\d{2})(\d{2})$/ : /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i).exec(value);
  if (!match) throw new Error('Invalid calendar time syntax');
  const fields: CalendarTimeFields = {
    year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
    hour: Number(match[4] ?? 0), minute: Number(match[5] ?? 0), second: Number(match[6] ?? 0),
  };
  const nominal = wallCoordinate(fields);
  if (fields.year < 1 || fields.year > 9999 || !sameFields(fields, utcFields(nominal))) {
    throw new Error('Invalid calendar date or time');
  }
  const utc = !dateOnly && Boolean(match[7]);
  if (options.tzid !== undefined && (dateOnly || utc)) {
    throw new Error('TZID cannot be combined with DATE or UTC');
  }
  if (dateOnly || (!utc && options.tzid === undefined)) {
    return { value, kind: dateOnly ? 'date' : 'floating', tzid: null, epochMilliseconds: null, unresolvedReason: null };
  }
  if (utc) return { value, kind: 'utc', tzid: null, epochMilliseconds: nominal, unresolvedReason: null };
  const tzid = options.tzid!;
  return { value, kind: 'zoned', tzid, ...resolveWall(fields, tzid) };
}

/** Adapter for already parsed content properties. */
export function timeFromProperty(property: Property): CalendarTime {
  const types = property.parameters.get('VALUE');
  const zones = property.parameters.get('TZID');
  if ((types && types.length !== 1) || (zones && zones.length !== 1)) {
    throw new Error('Ambiguous calendar time parameters');
  }
  const type = types?.[0]?.toUpperCase();
  if (type !== undefined && type !== 'DATE' && type !== 'DATE-TIME') {
    throw new Error('Unsupported calendar time value type');
  }
  return parseCalendarTime(property.value, {
    ...(type === undefined ? {} : { valueType: type }),
    ...(zones === undefined ? {} : { tzid: zones[0]! }),
  });
}

export function calendarTimeFields(time: CalendarTime): CalendarTimeFields {
  const value = time.value;
  return {
    year: Number(value.slice(0, 4)), month: Number(value.slice(4, 6)), day: Number(value.slice(6, 8)),
    hour: time.kind === 'date' ? 0 : Number(value.slice(9, 11)),
    minute: time.kind === 'date' ? 0 : Number(value.slice(11, 13)),
    second: time.kind === 'date' ? 0 : Number(value.slice(13, 15)),
  };
}

export function timeFromFields(fields: CalendarTimeFields, template: CalendarTime): CalendarTime {
  return parseCalendarTime(formatFields(fields, template.kind === 'date') + (template.kind === 'utc' ? 'Z' : ''), {
    ...(template.kind === 'date' ? { valueType: 'DATE' as const } : {}),
    ...(template.tzid === null ? {} : { tzid: template.tzid }),
  });
}

/** Formatting a known instant does not guess between two ambiguous local instants. */
export function formatTimeAtInstant(epoch: number, tzid?: string): CalendarTime {
  if (!Number.isFinite(epoch) || Number.isNaN(new Date(epoch).getTime())) throw new Error('Invalid calendar instant');
  const fields = tzid === undefined ? utcFields(epoch) : zonedFields(epoch, formatter(tzid));
  if (fields.year < 1 || fields.year > 9999) throw new Error('Calendar instant is outside the supported year range');
  return {
    value: formatFields(fields, false) + (tzid === undefined ? 'Z' : ''),
    kind: tzid === undefined ? 'utc' : 'zoned', tzid: tzid ?? null,
    epochMilliseconds: epoch, unresolvedReason: null,
  };
}

/** DATE/floating require the caller's explicit interpretation zone. */
export function resolveCalendarTime(time: CalendarTime, explicitZone: string): number {
  if (time.epochMilliseconds !== null) return time.epochMilliseconds;
  if (time.kind === 'zoned' || time.kind === 'utc') throw new Error('Calendar time is unresolved');
  const result = resolveWall(calendarTimeFields(time), explicitZone);
  if (result.epochMilliseconds === null) throw new Error('Calendar time is unresolved in the supplied time zone');
  return result.epochMilliseconds;
}

export function wallCoordinate(fields: CalendarTimeFields): number {
  const date = new Date(0);
  date.setUTCFullYear(fields.year, fields.month - 1, fields.day);
  date.setUTCHours(fields.hour, fields.minute, fields.second, 0);
  return date.getTime();
}

export function utcFields(epoch: number): CalendarTimeFields {
  const date = new Date(epoch);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(),
    hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds() };
}

function resolveWall(fields: CalendarTimeFields, zone: string): Pick<CalendarTime, 'epochMilliseconds' | 'unresolvedReason'> {
  let format: Intl.DateTimeFormat;
  try { format = formatter(zone); }
  catch { return { epochMilliseconds: null, unresolvedReason: 'unknown-timezone' }; }
  const nominal = wallCoordinate(fields);
  const offsets = new Set<number>();
  // Sample both sides of a transition, then round-trip each possible offset.
  for (const hours of [-36, 0, 36]) {
    const sample = nominal + hours * 3_600_000;
    offsets.add(wallCoordinate(zonedFields(sample, format)) - sample);
  }
  const matches = [...offsets].map(offset => nominal - offset)
    .filter(instant => sameFields(fields, zonedFields(instant, format)));
  if (matches.length === 1) return { epochMilliseconds: matches[0]!, unresolvedReason: null };
  return { epochMilliseconds: null,
    unresolvedReason: matches.length === 0 ? 'nonexistent-local-time' : 'ambiguous-local-time' };
}

function formatter(zone: string): Intl.DateTimeFormat {
  let format = formatters.get(zone);
  if (!format) {
    try {
      format = new Intl.DateTimeFormat('en-US', { timeZone: zone, calendar: 'gregory', numberingSystem: 'latn',
        era: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
        minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    } catch {
      throw new Error('Unsupported calendar time zone');
    }
    formatters.set(zone, format);
  }
  return format;
}

function zonedFields(epoch: number, format: Intl.DateTimeFormat): CalendarTimeFields {
  const parts = Object.fromEntries(format.formatToParts(epoch).map(part => [part.type, part.value]));
  return { year: parts.era === 'BC' ? 1 - Number(parts.year) : Number(parts.year),
    month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}

function sameFields(a: CalendarTimeFields, b: CalendarTimeFields): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day &&
    a.hour === b.hour && a.minute === b.minute && a.second === b.second;
}

function formatFields(fields: CalendarTimeFields, dateOnly: boolean): string {
  const pad = (value: number, length = 2) => String(value).padStart(length, '0');
  const date = pad(fields.year, 4) + pad(fields.month) + pad(fields.day);
  return dateOnly ? date : date + 'T' + pad(fields.hour) + pad(fields.minute) + pad(fields.second);
}
