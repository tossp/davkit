// Synthetic behavior cases based on dav-mcp c57f624 (MIT; THIRD_PARTY_NOTICES.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { expandEvents } from '../dist/ical/expand.js';
const event = body => `BEGIN:VEVENT\r\n${body.replaceAll('\n', '\r\n')}\r\nEND:VEVENT\r\n`;
const calendar = (...events) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('')}END:VCALENDAR\r\n`;
const expand = (raw, extra = {}) => expandEvents(raw, { start: '20260301T000000Z', end: '20260305T000000Z', timeZone: 'UTC', ...extra });
const starts = result => result.map(item => item.start.value);

test('unordered exceptions move in/out, cancel, and retain original identities', () => {
  const master = event('UID:moves\nDTSTART:20260301T090000Z\nDURATION:PT1H\nRRULE:FREQ=DAILY;COUNT=10');
  const moveOut = event('UID:moves\nRECURRENCE-ID:20260302T090000Z\nDTSTART:20260401T090000Z');
  const moveIn = event('UID:moves\nRECURRENCE-ID:20260310T090000Z\nDTSTART:20260302T120000Z');
  const cancel = event('UID:moves\nRECURRENCE-ID:20260303T090000Z\nSTATUS:CANCELLED');
  const change = event('UID:moves\nRECURRENCE-ID:20260304T090000Z\nDTSTART:20260304T110000Z');
  for (const parts of [[master, moveOut, moveIn, cancel, change], [change, cancel, moveIn, moveOut, master]]) {
    const result = expand(calendar(...parts));
    assert.deepEqual(starts(result), ['20260301T090000Z', '20260302T120000Z', '20260304T110000Z']);
    assert.deepEqual(result.map(item => item.recurrenceId), ['20260301T090000Z', '20260310T090000Z', '20260304T090000Z']);
    assert.equal(result[1].component.properties.find(property => property.name === 'RECURRENCE-ID').rawValue, '20260310T090000Z');
  }
});

test('moved occurrence colliding with another start retains both identities', () => {
  const result = expand(calendar(event('UID:collision\nDTSTART:20260301T090000Z\nRRULE:FREQ=DAILY;COUNT=3'), event('UID:collision\nRECURRENCE-ID:20260302T090000Z\nDTSTART:20260303T090000Z')));
  assert.deepEqual(starts(result), ['20260301T090000Z', '20260303T090000Z', '20260303T090000Z']);
  assert.equal(new Set(result.map(item => item.recurrenceId)).size, 3);
});

test('UTC recurrence selector resolves against TZID master', () => {
  const result = expand(calendar(event('UID:tz\nDTSTART;TZID=America/New_York:20260307T090000\nRRULE:FREQ=DAILY;COUNT=2'), event('UID:tz\nRECURRENCE-ID:20260308T130000Z\nDTSTART:20260308T160000Z')), { start: '20260307T000000Z', end: '20260309T000000Z' });
  assert.deepEqual(result.map(item => new Date(item.startInstant).toISOString()), ['2026-03-07T14:00:00.000Z', '2026-03-08T16:00:00.000Z']);
  assert.equal(result[1].recurrenceId, '20260308T130000Z');
});

test('cancelled master suppresses entire group including overrides', () => {
  assert.deepEqual(expand(calendar(event('UID:cancelled\nDTSTART:20260301T090000Z\nRRULE:FREQ=DAILY;COUNT=3\nSTATUS:CANCELLED'), event('UID:cancelled\nRECURRENCE-ID:20260302T090000Z\nDTSTART:20260302T100000Z'))), []);
});

test('masterless stored detached instance is returned, cancelled one omitted', () => {
  const result = expand(calendar(event('UID:detached\nRECURRENCE-ID:20260201T090000Z\nDTSTART:20260302T090000Z'), event('UID:cancelled\nRECURRENCE-ID:20260301T090000Z\nSTATUS:CANCELLED')));
  assert.deepEqual(starts(result), ['20260302T090000Z']);
  assert.equal(result[0].recurrenceId, '20260201T090000Z');
});

test('duplicate identities rejected regardless of SEQUENCE, order or selector zone', () => {
  const master = event('UID:duplicate\nDTSTART;TZID=America/New_York:20260301T090000\nRRULE:FREQ=DAILY;COUNT=2');
  const one = event('UID:duplicate\nRECURRENCE-ID;TZID=America/New_York:20260302T090000\nDTSTART:20260302T100000Z\nSEQUENCE:1');
  const two = event('UID:duplicate\nRECURRENCE-ID:20260302T140000Z\nDTSTART:20260302T110000Z\nSEQUENCE:2');
  for (const parts of [[master, one, two], [two, one, master], [master, master]]) {
    assert.throws(() => expand(calendar(...parts)), /duplicate/);
  }
});

test('only VEVENT is expanded, independent UID groups are never merged', () => {
  const todo = 'BEGIN:VTODO\r\nUID:todo\r\nDTSTART:PRIVATE\r\nRRULE:FREQ=PRIVATE\r\nEND:VTODO\r\n';
  const journal = 'BEGIN:VJOURNAL\r\nUID:journal\r\nEND:VJOURNAL\r\n';
  assert.deepEqual(starts(expand(calendar(todo, journal, event('UID:a\nDTSTART:20260301T100000Z'), event('UID:b\nDTSTART:20260301T090000Z')))), ['20260301T090000Z', '20260301T100000Z']);
});

for (const props of [
  'RRULE:FREQ=PRIVATE', 'RRULE:FREQ=DAILY;COUNT=-1', 'RRULE:FREQ=DAILY;INTERVAL=0',
  'RRULE:FREQ=DAILY;COUNT=0', 'RRULE:FREQ=DAILY;INTERVAL=1.5',
  'RRULE:FREQ=DAILY;COUNT=1;COUNT=2', 'RRULE:FREQ=DAILY;COUNT=1;UNTIL=20260401T000000Z',
  'RRULE:FREQ=MONTHLY;BYMONTH=13', 'RRULE:FREQ=DAILY\nRRULE:FREQ=WEEKLY',
  'RRULE:FREQ=DAILY;BYUNKNOWN=1', 'RRULE:FREQ=YEARLY;BYEASTER=1',
  'RRULE:FREQ=WEEKLY;BYMONTHDAY=1', 'RRULE:FREQ=MONTHLY;BYYEARDAY=1',
  'RRULE:FREQ=DAILY;BYWEEKNO=1', 'RRULE:FREQ=YEARLY;BYWEEKNO=1;BYDAY=1MO',
  'RRULE:FREQ=DAILY;BYDAY=1MO', 'RRULE:FREQ=MONTHLY;BYDAY=0MO',
  'RRULE:FREQ=MONTHLY;BYSETPOS=0;BYDAY=MO', 'RRULE:FREQ=MONTHLY;BYSETPOS=1',
  'RRULE:FREQ=DAILY;BYHOUR=24', 'RRULE:FREQ=MINUTELY;BYSECOND=61',
  'RRULE:FREQ=YEARLY;BYMONTHDAY=0', 'RRULE:FREQ=YEARLY;BYYEARDAY=-367',
  'RRULE:FREQ=YEARLY;BYWEEKNO=-54', 'RRULE:FREQ=DAILY;WKST=PRIVATE',
  'RRULE:FREQ=DAILY;UNTIL=20260302T090000',
  'EXRULE:FREQ=DAILY', 'RDATE;VALUE=PERIOD:20260303T090000Z/PT1H',
  'RDATE:20260303T090000Z/20260303T100000Z', 'RDATE;TZID=PRIVATE:20260303T090000',
  'EXDATE:PRIVATE', 'RDATE;VALUE=DATE:20260303', 'EXDATE;VALUE=DATE:20260303',
  'RECURRENCE-ID;RANGE=THISANDFUTURE:20260302T090000Z',
  'DTEND:20260301T100000Z\nDURATION:PT1H', 'DTEND:20260301T080000Z',
  'DTEND:20260301T090000Z', 'DURATION:-PT1H', 'DURATION:PT0H',
  'DTSTART:20260301T100000Z',
]) {
  test(`safe failure: ${props.replaceAll('\n', ' / ')}`, () => {
    const raw = calendar(event(`UID:PRIVATE\nSUMMARY:PRIVATE\nDTSTART:20260301T090000Z\n${props}`));
    assert.throws(() => expand(raw), error => error instanceof Error && !error.message.includes('PRIVATE'));
  });
}

test('DATE and zoned UNTIL shapes, and DATE subdaily rules fail explicitly', () => {
  for (const props of ['RRULE:FREQ=HOURLY', 'RRULE:FREQ=DAILY;BYHOUR=9', 'RRULE:FREQ=DAILY;UNTIL=20260302T000000Z', 'RDATE:20260302T000000Z', 'DTEND:20260302T000000Z', 'DURATION:PT24H']) {
    assert.throws(() => expand(calendar(event(`UID:date\nDTSTART;VALUE=DATE:20260301\n${props}`))));
  }
  assert.throws(() => expand(calendar(event('UID:zoned\nDTSTART;TZID=America/New_York:20260301T090000\nRRULE:FREQ=DAILY;UNTIL=20260302T090000'))));
});

test('unknown custom TZID and DST gaps/folds fail; VTIMEZONE is not compiled', () => {
  const zone = 'BEGIN:VTIMEZONE\r\nTZID:PRIVATE\r\nEND:VTIMEZONE\r\n';
  assert.throws(() => expand(calendar(zone, event('UID:tz\nDTSTART;TZID=PRIVATE:20260301T090000'))));
  for (const start of ['20260308T023000', '20261101T013000']) {
    assert.throws(() => expand(calendar(event(`UID:dst\nDTSTART;TZID=America/New_York:${start}`)), { start: '20260101T000000Z', end: '20270101T000000Z' }));
    assert.throws(() => expand(calendar(event(`UID:dst\nDTSTART:${start}`)), { start: '20260101T000000Z', end: '20270101T000000Z', timeZone: 'America/New_York' }));
  }
  assert.throws(() => expand(calendar(event('UID:generated-gap\nDTSTART;TZID=America/New_York:20260307T023000\nRRULE:FREQ=DAILY;COUNT=3')), { start: '20260307T000000Z', end: '20260310T000000Z' }));
  assert.throws(() => expand(calendar(event('UID:generated-fold\nDTSTART;TZID=America/New_York:20261031T013000\nRRULE:FREQ=DAILY;COUNT=3')), { start: '20261031T000000Z', end: '20261103T000000Z' }));
});

test('window edge inside a DST fold cannot silently hide an ambiguous rule candidate', () => {
  const raw = calendar(event('UID:edge-fold\nDTSTART;TZID=America/New_York:20261031T013000\nRRULE:FREQ=DAILY;COUNT=3'));
  assert.throws(() => expand(raw, { start: '20261031T000000Z', end: '20261101T061500Z' }));
});

test('detached DATE identities retain DATE values and reject date-time selectors', () => {
  const master = event('UID:date-override\nDTSTART;VALUE=DATE:20260301\nRRULE:FREQ=DAILY;COUNT=2');
  const moved = event('UID:date-override\nRECURRENCE-ID;VALUE=DATE:20260302\nDTSTART;VALUE=DATE:20260303');
  const result = expand(calendar(moved, master));
  assert.deepEqual(starts(result), ['20260301', '20260303']);
  assert.deepEqual(result.map(item => item.recurrenceId), ['20260301', '20260302']);
  assert.throws(() => expand(calendar(master, event('UID:date-override\nRECURRENCE-ID:20260302T000000Z\nSTATUS:CANCELLED'))));
});

test('detached recurrence properties cannot be silently ignored', () => {
  for (const property of ['RRULE:FREQ=DAILY;COUNT=2', 'RDATE:20260303T090000Z', 'EXDATE:20260303T090000Z']) {
    assert.throws(() => expand(calendar(event(`UID:detached-rule\nRECURRENCE-ID:20260301T090000Z\nDTSTART:20260302T090000Z\n${property}`))));
  }
});

test('candidate budget bounds historical iteration, empty cycles and Cartesian products', () => {
  const cases = [
    'FREQ=SECONDLY',
    'FREQ=SECONDLY;BYMONTH=12',
    `FREQ=YEARLY;COUNT=1;BYHOUR=${Array.from({ length: 24 }, (_, n) => n).join(',')};BYMINUTE=${Array.from({ length: 60 }, (_, n) => n).join(',')};BYSECOND=0,1,2;BYSETPOS=1`,
  ];
  for (const rule of cases) {
    assert.throws(() => expand(calendar(event(`UID:budget\nDTSTART:20260301T090000Z\nRRULE:${rule}`)), { maxCandidates: 500 }), /budget/);
  }
  for (const value of [0, -1, 1.5, Infinity, NaN]) {
    assert.throws(() => expand(calendar(event('UID:budget\nDTSTART:20260301T090000Z')), { maxCandidates: value }), /budget/);
  }
  const raw = calendar(event('UID:seconds\nDTSTART:20260301T090000Z\nRRULE:FREQ=SECONDLY;COUNT=3'));
  assert.equal(expand(raw, { maxCandidates: 100 }).length, 3);
});

test('strict half-open UTC window and explicit zone are mandatory', () => {
  const raw = calendar(event('UID:window\nDTSTART:20260301T090000Z'));
  for (const extra of [{ start: '20260301T000000' }, { end: '20260301T000000Z' }, { start: '20260230T000000Z' }, { start: '2026-03-01T00:00:00Z' }, { timeZone: '' }, { timeZone: 'PRIVATE' }]) {
    assert.throws(() => expand(raw, extra), error => !error.message.includes('PRIVATE'));
  }
});
