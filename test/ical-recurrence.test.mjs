// Synthetic behavior cases based on dav-mcp c57f624 (MIT; THIRD_PARTY_NOTICES.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { expandEvents } from '../dist/ical/expand.js';

const event = body => `BEGIN:VEVENT\r\n${body.replaceAll('\n', '\r\n')}\r\nEND:VEVENT\r\n`;
const calendar = (...events) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('')}END:VCALENDAR\r\n`;
const expand = (raw, start = '20260101T000000Z', end = '20280101T000000Z', extra = {}) =>
  expandEvents(raw, { start, end, timeZone: 'UTC', ...extra });
const starts = output => output.map(item => item.start.value);
const utcStarts = output => output.map(item => new Date(item.startInstant).toISOString());

for (const [start, rule, expected] of [
  ['20260131T090000Z', 'FREQ=MONTHLY;COUNT=3', ['20260131T090000Z', '20260331T090000Z', '20260531T090000Z']],
  ['20260130T090000Z', 'FREQ=MONTHLY;BYMONTHDAY=-1;BYMONTH=1,3;UNTIL=20260401T000000Z', ['20260130T090000Z', '20260131T090000Z', '20260331T090000Z']],
  ['20260112T090000Z', 'FREQ=MONTHLY;BYDAY=2MO;COUNT=3', ['20260112T090000Z', '20260209T090000Z', '20260309T090000Z']],
  ['20260126T090000Z', 'FREQ=MONTHLY;BYDAY=-1MO;COUNT=3', ['20260126T090000Z', '20260223T090000Z', '20260330T090000Z']],
  ['20260130T090000Z', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3', ['20260130T090000Z', '20260227T090000Z', '20260331T090000Z']],
  ['20260105T090000Z', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4', ['20260105T090000Z', '20260107T090000Z', '20260119T090000Z', '20260121T090000Z']],
  ['20260410T090000Z', 'FREQ=YEARLY;BYYEARDAY=100;COUNT=2', ['20260410T090000Z', '20270410T090000Z']],
  ['20261231T090000Z', 'FREQ=YEARLY;BYYEARDAY=-1;COUNT=2', ['20261231T090000Z', '20271231T090000Z']],
  ['20260112T090000Z', 'FREQ=YEARLY;BYDAY=2MO;COUNT=2', ['20260112T090000Z', '20270111T090000Z']],
  ['20260112T090000Z', 'FREQ=YEARLY;BYMONTH=1,2;BYDAY=2MO;COUNT=3', ['20260112T090000Z', '20260209T090000Z', '20270111T090000Z']],
  ['20260301T090000Z', 'FREQ=HOURLY;INTERVAL=2;BYMINUTE=15,45;COUNT=3', ['20260301T090000Z', '20260301T091500Z', '20260301T094500Z', '20260301T111500Z']],
  ['20260301T090000Z', 'FREQ=MINUTELY;INTERVAL=5;BYSECOND=10,20;COUNT=3', ['20260301T090000Z', '20260301T090010Z', '20260301T090020Z', '20260301T090510Z']],
  ['20260301T090000Z', 'FREQ=SECONDLY;INTERVAL=10;COUNT=3', ['20260301T090000Z', '20260301T090010Z', '20260301T090020Z']],
  ['20260301T090000Z', 'FREQ=DAILY;BYHOUR=9,17;COUNT=4', ['20260301T090000Z', '20260301T170000Z', '20260302T090000Z', '20260302T170000Z']],
  ['20260301T090000Z', 'FREQ=HOURLY;BYHOUR=9,11;COUNT=3', ['20260301T090000Z', '20260301T110000Z', '20260302T090000Z']],
  ['20260301T090000Z', 'FREQ=DAILY;BYHOUR=9,17;BYMINUTE=10,20;BYSETPOS=2,-1;COUNT=3', ['20260301T090000Z', '20260301T092000Z', '20260301T172000Z', '20260302T092000Z']],
  ['20260301T090059Z', 'FREQ=MINUTELY;BYSECOND=59,60;COUNT=2', ['20260301T090059Z', '20260301T090159Z']],
]) {
  test(`rule: ${rule}`, () => {
    const raw = calendar(event(`UID:rule\nDTSTART:${start}\nDURATION:PT1H\nRRULE:${rule}`));
    const result = expand(raw);
    assert.deepEqual(starts(result), expected);
    for (const occurrence of result) {
      assert.equal(occurrence.uid, 'rule');
      assert.equal(occurrence.recurrenceId, occurrence.start.value);
      assert.equal(occurrence.endInstant - occurrence.startInstant, 3600000);
      assert.equal(occurrence.component.kind, 'VEVENT');
    }
  });
}

test('WKST changes biweekly BYDAY cycles (RFC example)', () => {
  const raw = wkst => calendar(event(`UID:wkst\nDTSTART:19970805T090000Z\nRRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=${wkst}`));
  assert.deepEqual(starts(expand(raw('MO'), '19970801T000000Z', '19970901T000000Z')),
    ['19970805T090000Z', '19970810T090000Z', '19970819T090000Z', '19970824T090000Z']);
  assert.deepEqual(starts(expand(raw('SU'), '19970801T000000Z', '19970901T000000Z')),
    ['19970805T090000Z', '19970817T090000Z', '19970819T090000Z', '19970831T090000Z']);
});

test('BYWEEKNO includes adjacent civil years, negative weeks and WKST', () => {
  const one = (start, rule, lo, hi) => starts(expand(calendar(event(`UID:week\nDTSTART:${start}\nRRULE:${rule}`)), lo, hi));
  assert.deepEqual(one('20191230T090000Z', 'FREQ=YEARLY;BYWEEKNO=1;BYDAY=MO;COUNT=3', '20191201T000000Z', '20230101T000000Z'),
    ['20191230T090000Z', '20210104T090000Z', '20220103T090000Z']);
  assert.deepEqual(one('20200101T090000Z', 'FREQ=YEARLY;BYWEEKNO=-1;BYDAY=SU;COUNT=2', '20200101T000000Z', '20230101T000000Z'),
    ['20200101T090000Z', '20210103T090000Z', '20220102T090000Z']);
  assert.deepEqual(one('20200101T090000Z', 'FREQ=YEARLY;BYWEEKNO=1;BYDAY=SU;WKST=SU;COUNT=2', '20200101T000000Z', '20230101T000000Z'),
    ['20200101T090000Z', '20210103T090000Z', '20220102T090000Z']);
  // BYWEEKNO without BYDAY expands every day in the selected week.
  assert.deepEqual(one('20200101T090000Z', 'FREQ=YEARLY;BYWEEKNO=1;COUNT=4', '20200101T000000Z', '20200201T000000Z'),
    ['20200101T090000Z', '20200102T090000Z', '20200103T090000Z', '20200104T090000Z']);
});

test('BYWEEKNO BYSETPOS selects inside civil-year frequency cycles', () => {
  const raw = calendar(event('UID:week-position\nDTSTART:20200101T090000Z\nRRULE:FREQ=YEARLY;BYWEEKNO=1,-1;BYDAY=MO,SU;BYSETPOS=1,-1;COUNT=4'));
  assert.deepEqual(starts(expand(raw, '20200101T000000Z', '20220101T000000Z')),
    ['20200101T090000Z', '20200105T090000Z', '20201228T090000Z', '20210103T090000Z', '20211227T090000Z']);
});

test('BYSECOND 60 uses the non-leap-second fallback for SECONDLY filters', () => {
  const raw = calendar(event('UID:leap-second\nDTSTART:20260301T090058Z\nRRULE:FREQ=SECONDLY;BYSECOND=60;COUNT=2'));
  assert.deepEqual(starts(expand(raw)), ['20260301T090058Z', '20260301T090059Z', '20260301T090159Z']);
});

test('DTSTART is independently unioned; COUNT belongs only to RRULE results', () => {
  const raw = calendar(event('UID:union\nDTSTART:20260101T090000Z\nRRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=2'));
  assert.deepEqual(starts(expand(raw)), ['20260101T090000Z', '20260130T090000Z', '20260227T090000Z']);
});

test('RDATE/EXDATE lists union, deduplication, exclusion and RDATE-only', () => {
  const raw = calendar(event('UID:lists\nDTSTART:20260301T090000Z\nRRULE:FREQ=DAILY;COUNT=4\nEXDATE:20260301T090000Z,20260302T090000Z\nEXDATE:20260304T090000Z\nRDATE:20260305T090000Z,20260306T090000Z\nRDATE:20260303T090000Z,20260307T090000Z,20260305T090000Z'));
  assert.deepEqual(starts(expand(raw)), ['20260303T090000Z', '20260305T090000Z', '20260306T090000Z', '20260307T090000Z']);
  assert.deepEqual(starts(expand(calendar(event('UID:only\nDTSTART:20260301T090000Z\nRDATE:20260302T090000Z,20260301T090000Z')))),
    ['20260301T090000Z', '20260302T090000Z']);
  const date = expand(calendar(event('UID:dates\nDTSTART;VALUE=DATE:20260301\nRRULE:FREQ=DAILY;COUNT=3\nEXDATE;VALUE=DATE:20260301,20260302\nRDATE;VALUE=DATE:20260304,20260305')));
  assert.deepEqual(starts(date), ['20260303', '20260304', '20260305']);
  assert.ok(date.every(item => item.start.kind === 'date' && item.recurrenceId.length === 8 && item.endInstant - item.startInstant === 86400000));
});

test('UNTIL is inclusive, with DATE, floating and zoned typing', () => {
  for (const [dtstart, until, expected] of [
    ['20260301T090000Z', '20260302T090000Z', ['20260301T090000Z', '20260302T090000Z']],
    ['20260301T090000', '20260302T090000', ['20260301T090000', '20260302T090000']],
    [';VALUE=DATE:20260301', '20260302', ['20260301', '20260302']],
    [';TZID=America/New_York:20260301T090000', '20260302T140000Z', ['20260301T090000', '20260302T090000']],
  ]) {
    const line = dtstart.startsWith(';') ? `DTSTART${dtstart}` : `DTSTART:${dtstart}`;
    assert.deepEqual(starts(expand(calendar(event(`UID:until\n${line}\nRRULE:FREQ=DAILY;UNTIL=${until}`)))), expected);
  }
});

test('historical series include overlapping starts before lower boundary', () => {
  const result = expand(calendar(event('UID:old\nDTSTART:20000101T230000Z\nDURATION:PT2H\nRRULE:FREQ=DAILY')), '20261001T000000Z', '20261002T000000Z');
  assert.deepEqual(starts(result), ['20260930T230000Z', '20261001T230000Z']);
  const raw = calendar(event('UID:left\nDTSTART:20260930T230000Z\nDURATION:PT1H'), event('UID:right\nDTSTART:20261002T000000Z'), event('UID:point\nDTSTART:20261001T000000Z'), event('UID:long\nDTSTART:20260101T000000Z\nDTEND:20270101T000000Z'));
  assert.deepEqual(starts(expand(raw, '20261001T000000Z', '20261002T000000Z')), ['20260101T000000Z', '20261001T000000Z']);
});

test('DATE and floating explicitly use the supplied zone, including duration DST semantics', () => {
  for (const prefix of ['DTSTART;TZID=America/New_York:', 'DTSTART:']) {
    const run = duration => expand(calendar(event(`UID:dst\n${prefix}20260307T090000\nDURATION:${duration}\nRRULE:FREQ=DAILY;COUNT=2`)), '20260307T000000Z', '20260310T000000Z', { timeZone: 'America/New_York' });
    const nominal = run('P1D'), exact = run('PT24H');
    assert.deepEqual(utcStarts(nominal), ['2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z']);
    assert.equal(nominal[0].endInstant - nominal[0].startInstant, 23 * 3600000);
    assert.equal(exact[0].endInstant - exact[0].startInstant, 24 * 3600000);
    assert.equal(nominal[0].end.value, '20260308T090000');
    assert.equal(exact[0].end.value, '20260308T100000');
  }
  const date = expand(calendar(event('UID:day\nDTSTART;VALUE=DATE:20260308')), '20260308T000000Z', '20260310T000000Z', { timeZone: 'America/New_York' });
  assert.equal(date[0].end.value, '20260309');
  assert.equal(date[0].endInstant - date[0].startInstant, 23 * 3600000);
  assert.equal(date[0].start.epochMilliseconds, null);
});

test('TZID RDATE/EXDATE lists retain wall-clock recurrence identity across DST', () => {
  const raw = calendar(event('UID:tz-lists\nDTSTART;TZID=America/New_York:20260307T090000\nDURATION:P1D\nRRULE:FREQ=DAILY;COUNT=4\nEXDATE;TZID="America/New_York":20260309T090000,20260310T090000\nRDATE;TZID=America/New_York:20260311T090000,20260308T090000'));
  const result = expand(raw, '20260307T000000Z', '20260312T000000Z');
  assert.deepEqual(utcStarts(result), ['2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-11T13:00:00.000Z']);
  assert.deepEqual(result.map(item => item.recurrenceId), ['20260307T090000', '20260308T090000', '20260311T090000']);
});

test('expired UNTIL bounds empty cycles without scanning to the window end', () => {
  const raw = calendar(event('UID:expired\nDTSTART:20000101T090000Z\nRRULE:FREQ=SECONDLY;BYMONTH=12;UNTIL=20000101T090100Z'));
  assert.deepEqual(expand(raw, '20260101T000000Z', '20270101T000000Z', { maxCandidates: 1000 }), []);
});

test('DTEND means exact duration and retains its own zone metadata', () => {
  const raw = calendar(event('UID:end-zone\nDTSTART;TZID=America/New_York:20260307T090000\nDTEND;TZID=Europe/London:20260307T160000\nRRULE:FREQ=DAILY;COUNT=2'));
  const result = expand(raw);
  assert.deepEqual(result.map(item => item.end.value), ['20260307T160000', '20260308T150000']);
  assert.ok(result.every(item => item.end.tzid === 'Europe/London' && item.endInstant - item.startInstant === 2 * 3600000));
});

test('known exact duration ending in a fold remains a known instant', () => {
  for (const line of ['DTSTART;TZID=America/New_York:20261101T003000', 'DTSTART:20261101T003000']) {
    const result = expand(calendar(event(`UID:fold-end\n${line}\nDURATION:PT2H`)), '20261101T000000Z', '20261102T000000Z', { timeZone: 'America/New_York' });
    assert.equal(result[0].end.value, '20261101T013000');
    assert.equal(result[0].endInstant - result[0].startInstant, 7200000);
  }
});

test('host TZ does not change floating interpretation', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'Pacific/Honolulu';
    const raw = calendar(event('UID:floating\nDTSTART:20260301T090000'));
    assert.deepEqual(utcStarts(expand(raw, '20260301T000000Z', '20260302T000000Z', { timeZone: 'Asia/Shanghai' })), ['2026-03-01T01:00:00.000Z']);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('year 0001 and leap-day recurrence do not normalize invalid dates', () => {
  assert.deepEqual(starts(expand(calendar(event('UID:early\nDTSTART:00010101T090000Z\nRRULE:FREQ=YEARLY;COUNT=2')), '00010101T000000Z', '00030101T000000Z')), ['00010101T090000Z', '00020101T090000Z']);
  assert.deepEqual(starts(expand(calendar(event('UID:leap\nDTSTART:20240229T090000Z\nRRULE:FREQ=YEARLY;COUNT=2')), '20240101T000000Z', '20290101T000000Z')), ['20240229T090000Z', '20280229T090000Z']);
});
