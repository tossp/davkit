import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCalendarTime, parseCalendarDuration } from '../dist/ical/index.js';
import { formatTimeAtInstant, resolveCalendarTime, timeFromProperty } from '../dist/ical/time.js';
import { addCalendarDuration } from '../dist/ical/duration.js';
import { parsePropertyLine } from '../dist/content/index.js';

const instant = iso => Date.parse(iso);

test('UTC, DATE and floating values retain their distinct meanings without a host time zone', () => {
  const utc = parseCalendarTime('20261102T090000Z');
  assert.equal(utc.kind, 'utc');
  assert.equal(utc.epochMilliseconds, instant('2026-11-02T09:00:00Z'));
  const date = parseCalendarTime('20261102', { valueType: 'DATE' });
  assert.equal(date.kind, 'date');
  assert.equal(date.value, '20261102');
  assert.equal(date.epochMilliseconds, null);
  const floating = parseCalendarTime('20261102T090000');
  assert.equal(floating.kind, 'floating');
  assert.equal(floating.epochMilliseconds, null);
  assert.equal(resolveCalendarTime(floating, 'America/New_York'), instant('2026-11-02T14:00:00Z'));
  assert.equal(resolveCalendarTime(floating, 'Asia/Shanghai'), instant('2026-11-02T01:00:00Z'));
  assert.equal(resolveCalendarTime(date, 'Asia/Shanghai'), instant('2026-11-01T16:00:00Z'));
  assert.equal(parseCalendarTime('00120101T000000Z').epochMilliseconds, instant('0012-01-01T00:00:00Z'));
});

test('IANA zones resolve valid wall times while unknown zones, DST gaps and folds remain explicit', () => {
  for (const [value, expected] of [
    ['20260701T090000', '2026-07-01T13:00:00Z'],
    ['20261102T090000', '2026-11-02T14:00:00Z'],
  ]) {
    const time = parseCalendarTime(value, { tzid: 'America/New_York' });
    assert.equal(time.kind, 'zoned');
    assert.equal(time.tzid, 'America/New_York');
    assert.equal(time.epochMilliseconds, instant(expected));
    assert.equal(time.unresolvedReason, null);
  }
  for (const [value, tzid, reason] of [
    ['20260308T023000', 'America/New_York', 'nonexistent-local-time'],
    ['20261101T013000', 'America/New_York', 'ambiguous-local-time'],
    ['20261102T090000', 'Synthetic/Custom', 'unknown-timezone'],
  ]) {
    const time = parseCalendarTime(value, { tzid });
    assert.equal(time.value, value);
    assert.equal(time.epochMilliseconds, null);
    assert.equal(time.unresolvedReason, reason);
    assert.throws(() => resolveCalendarTime(time, 'UTC'), /unresolved/);
  }
  assert.throws(() => resolveCalendarTime(parseCalendarTime('20260308T023000'), 'America/New_York'), /unresolved/);
});

test('invalid calendar values fail before unknown-zone projection and time parameters must be unambiguous', () => {
  for (const value of ['20260229T090000', '20260431T090000', '20261102T240000',
    '20261102T096000', '20261102T090060', '00000101T000000']) {
    assert.throws(() => parseCalendarTime(value, { tzid: 'Synthetic/Custom' }), /Invalid calendar/);
  }
  for (const operation of [
    () => parseCalendarTime('20261102'),
    () => parseCalendarTime('20261102', { valueType: 'DATE', tzid: 'UTC' }),
    () => parseCalendarTime('20261102T090000Z', { tzid: 'UTC' }),
    () => parseCalendarTime('20261102T090000', { tzid: '' }),
    () => timeFromProperty(parsePropertyLine('DTSTART;VALUE=DATE;VALUE=DATE:20261102')),
    () => timeFromProperty(parsePropertyLine('DTSTART;VALUE=TEXT:20261102T090000Z')),
  ]) assert.throws(operation);
  assert.equal(timeFromProperty(parsePropertyLine('DTSTART;VALUE=date:20261102')).kind, 'date');
  assert.equal(timeFromProperty(parsePropertyLine('DTSTART;TZID="Asia/Shanghai":20261102T090000')).epochMilliseconds,
    instant('2026-11-02T01:00:00Z'));
});

test('formatting a known instant retains its exact identity even inside a local fold', () => {
  const epoch = instant('2026-11-01T06:30:00Z');
  const zoned = formatTimeAtInstant(epoch, 'America/New_York');
  assert.equal(zoned.value, '20261101T013000');
  assert.equal(zoned.epochMilliseconds, epoch);
  assert.equal(zoned.unresolvedReason, null);
  assert.equal(parseCalendarTime(zoned.value, { tzid: zoned.tzid }).unresolvedReason, 'ambiguous-local-time');
  assert.equal(formatTimeAtInstant(epoch).value, '20261101T063000Z');
});

test('unsupported formatting zones never leak their input through native errors', () => {
  const marker = 'SYNTHETIC_PRIVATE_ZONE';
  assert.throws(() => formatTimeAtInstant(0, marker), error => {
    assert.equal(error.message, 'Unsupported calendar time zone');
    assert.equal(error.message.includes(marker), false);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('instant formatting and negative durations reject years before the calendar lower bound', () => {
  for (const tzid of [undefined, 'UTC']) {
    const start = parseCalendarTime('00010101T000000' + (tzid === undefined ? 'Z' : ''),
      tzid === undefined ? {} : { tzid });
    assert.equal(formatTimeAtInstant(start.epochMilliseconds, tzid).value, start.value);
    for (const duration of ['-PT24H', '-P1D']) {
      assert.throws(() => addCalendarDuration(start, parseCalendarDuration(duration)), /calendar|Calendar/);
    }
    assert.throws(() => formatTimeAtInstant(instant('0000-12-31T00:00:00Z'), tzid), /year range/);
  }
});

test('durations retain calendar days separately from precise seconds and validate their grammar', () => {
  assert.deepEqual(parseCalendarDuration('P2W'), { days: 14, seconds: 0 });
  assert.deepEqual(parseCalendarDuration('P1DT2H3M4S'), { days: 1, seconds: 7384 });
  assert.deepEqual(parseCalendarDuration('-PT15M'), { days: 0, seconds: -900 });
  assert.deepEqual(parseCalendarDuration('PT0S'), { days: 0, seconds: 0 });
  for (const value of ['P', 'PT', 'P1DT', 'P1W2D', 'P-1D', 'P1.5D', 'P999999999999999999W']) {
    assert.throws(() => parseCalendarDuration(value), /duration/);
  }
});

test('P1D and PT24H diverge across DST without changing a nominal local start hour', () => {
  const start = parseCalendarTime('20260307T120000', { tzid: 'America/New_York' });
  const day = addCalendarDuration(start, parseCalendarDuration('P1D'));
  const hours = addCalendarDuration(start, parseCalendarDuration('PT24H'));
  assert.equal(day.value, '20260308T120000');
  assert.equal(day.epochMilliseconds - start.epochMilliseconds, 23 * 3_600_000);
  assert.equal(hours.value, '20260308T130000');
  assert.equal(hours.epochMilliseconds - start.epochMilliseconds, 24 * 3_600_000);
  const mixed = addCalendarDuration(start, parseCalendarDuration('P1DT2H'));
  assert.equal(mixed.value, '20260308T140000');
  const autumn = parseCalendarTime('20261031T120000', { tzid: 'America/New_York' });
  assert.equal(addCalendarDuration(autumn, parseCalendarDuration('P1D')).epochMilliseconds - autumn.epochMilliseconds,
    25 * 3_600_000);
});

test('date durations stay dates and unresolved local arithmetic is never silently normalized', () => {
  assert.equal(addCalendarDuration(parseCalendarTime('20261231', { valueType: 'DATE' }),
    parseCalendarDuration('P1D')).value, '20270101');
  assert.throws(() => addCalendarDuration(parseCalendarTime('20261102', { valueType: 'DATE' }),
    parseCalendarDuration('PT24H')), /whole calendar days/);
  for (const value of ['20260307T023000', '20261031T013000']) {
    assert.throws(() => addCalendarDuration(parseCalendarTime(value, { tzid: 'America/New_York' }),
      parseCalendarDuration('P1D')), /unresolved/);
  }
});
