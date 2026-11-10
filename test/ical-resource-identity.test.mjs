import assert from 'node:assert/strict';
import test from 'node:test';
import { assertCalendarResourceIdentity } from '../dist/ical/index.js';

const lines = values => values.join('\r\n');
const component = (kind, body = []) => lines([`BEGIN:${kind}`, ...body, `END:${kind}`]);
const calendar = (...parts) => component('VCALENDAR', ['VERSION:2.0', ...parts]) + '\r\n';
const business = (kind = 'VEVENT', uid = 'synthetic', extra = []) => component(kind, [`UID:${uid}`, ...extra]);
const event = (...extra) => business('VEVENT', 'synthetic', extra);
const exception = (id, ...extra) => event(id, ...extra);
const expected = { kind: 'VEVENT', uid: 'synthetic' };
const guard = raw => assertCalendarResourceIdentity(raw, expected);
const alarm = component('VALARM', ['ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Synthetic']);
const observance = kind => component(kind, [
  'DTSTART:19700101T000000', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0000',
]);
const timezone = (tzid = 'Synthetic/Custom', ...children) => component('VTIMEZONE', [`TZID:${tzid}`, ...children]);

test('all three kinds require an exact nonempty UID and return void without editing', () => {
  for (const kind of ['VEVENT', 'VTODO', 'VJOURNAL']) {
    const raw = calendar(business(kind));
    assert.equal(assertCalendarResourceIdentity(raw, { kind, uid: 'synthetic' }), undefined);
    assert.equal(raw, calendar(business(kind)));
  }
  for (const selection of [
    { kind: 'UNKNOWN', uid: 'synthetic' }, { kind: 'VEVENT', uid: '' },
    { kind: 'VEVENT', uid: 7 },
  ]) assert.throws(() => assertCalendarResourceIdentity(calendar(event()), selection), TypeError);
});

test('UID comparison uses complete decoded scalar TEXT, escaped punctuation and folding', () => {
  for (const [encoded, uid] of [
    ['prefix,suffix', 'prefix,suffix'], ['prefix,', 'prefix,'],
    ['prefix\\,suffix\\;end\\\\tail\\nnext', 'prefix,suffix;end\\tail\nnext'],
    ['folded\r\n continuation', 'foldedcontinuation'],
  ]) {
    const raw = calendar(business('VEVENT', encoded));
    assert.equal(assertCalendarResourceIdentity(raw, { kind: 'VEVENT', uid }), undefined);
    assert.throws(() => assertCalendarResourceIdentity(raw, { kind: 'VEVENT', uid: 'prefix' }));
  }
  assert.doesNotThrow(() => guard(calendar(event().replace('UID:synthetic',
    'UID;VALUE=text;CHARSET="UTF-8":synthetic'))));
});

test('same UID master plus unordered multiple stored exceptions and RANGE are permitted', () => {
  const master = event('DTSTART:20261101T090000Z', 'RRULE:FREQ=DAILY');
  const one = exception('RECURRENCE-ID:20261102T090000Z', 'DTSTART:20261102T120000Z');
  const two = exception('RECURRENCE-ID;RANGE=THISANDFUTURE:20261103T090000Z', 'STATUS:CANCELLED');
  for (const parts of [[master, one, two], [two, one, master], [one, two]]) {
    assert.doesNotThrow(() => guard(calendar(...parts)));
  }
  assert.doesNotThrow(() => guard(calendar(exception('RECURRENCE-ID;RANGE=thisandfuture:20261102T090000Z'))));
});

test('DATE, floating, known zones and a single opaque custom clock support multiple exceptions', () => {
  for (const ids of [
    ['RECURRENCE-ID;VALUE=DATE:20261102', 'RECURRENCE-ID;VALUE=date:20261103'],
    ['RECURRENCE-ID:20261102T090000', 'RECURRENCE-ID;VALUE=DATE-TIME:20261103T090000'],
    ['RECURRENCE-ID;TZID=America/New_York:20261102T090000', 'RECURRENCE-ID:20261103T140000Z'],
    ['RECURRENCE-ID;TZID="Synthetic/Custom":20261102T090000', 'RECURRENCE-ID;TZID=Synthetic/Custom:20261103T090000'],
  ]) assert.doesNotThrow(() => guard(calendar(timezone(), ...ids.map(id => exception(id)))));
});

test('legal timezone observances and event/todo alarms are shared structure, not extra businesses', () => {
  const zone = timezone('Synthetic/Custom', observance('STANDARD'), observance('DAYLIGHT'));
  for (const kind of ['VEVENT', 'VTODO']) {
    const raw = calendar(zone, business(kind, 'synthetic', ['DTSTART;TZID=Synthetic/Custom:20261102T090000', alarm, alarm]));
    assert.doesNotThrow(() => assertCalendarResourceIdentity(raw, { kind, uid: 'synthetic' }));
  }
  // No custom timezone compilation or complete alarm/timezone semantic validation.
  assert.doesNotThrow(() => guard(calendar(timezone(), event(component('VALARM', ['ACTION:X-OPAQUE'])))));
  // Calendar/alarm metadata identities do not turn them into business components.
  assert.doesNotThrow(() => guard(calendar('UID:calendar-metadata', event(
    component('VALARM', ['UID:alarm-metadata', 'ACTION:DISPLAY'])))));
});

test('identity guard does not validate or authorize business fields, expand rules, or require a master', () => {
  assert.doesNotThrow(() => guard(calendar(event('DTSTART:broken', 'DTEND:broken', 'STATUS:broken',
    'RRULE:FREQ=X-OPAQUE', 'X-UNKNOWN;X-P="a,b":opaque'))));
  assert.doesNotThrow(() => guard(calendar(exception('RECURRENCE-ID:20261102T090000Z', 'DTSTART:broken'))));
});

test('LF, missing final newline, case-insensitive framing and literal escaped boundary text are safe', () => {
  const raw = calendar(event('DESCRIPTION:literal\\nBEGIN:VEVENT\\nUID:other\\nEND:VEVENT'));
  assert.doesNotThrow(() => guard(raw.replaceAll('\r\n', '\n').trimEnd()));
  assert.doesNotThrow(() => guard(raw.replaceAll('BEGIN:', 'begin:').replaceAll('END:', 'end:')
    .replaceAll('VCALENDAR', 'vcalendar').replaceAll('VEVENT', 'vevent')));
});

test('different UID, case, kind or unrelated sibling rejects the entire resource', () => {
  for (const part of [business('VEVENT', 'other'), business('VEVENT', 'Synthetic'),
    business('VTODO'), business('VJOURNAL')]) {
    assert.throws(() => guard(calendar(part)));
    assert.throws(() => guard(calendar(event(), part)));
  }
});

test('empty resources, timezone-only or alarm-only resources never count as a business match', () => {
  for (const raw of ['', calendar(), calendar(timezone()), calendar(alarm)]) assert.throws(() => guard(raw));
});

test('unknown top-level components cannot be hidden by the lossy business projection', () => {
  for (const name of ['X-UNKNOWN', 'VFREEBUSY', 'VCARD', 'VCALENDAR', 'VALARM', 'STANDARD', 'DAYLIGHT']) {
    assert.throws(() => guard(calendar(event(), component(name, ['UID:synthetic']))), name);
  }
});

test('all unknown, misplaced and deeper children are rejected recursively', () => {
  const hidden = business('VTODO', 'other');
  const nested = component('X-UNKNOWN', ['UID:synthetic']);
  for (const part of [
    event(hidden), event(nested), event(timezone()), event(observance('STANDARD')),
    event(component('VALARM', [hidden])), event(component('VALARM', [nested])),
    event(component('VALARM', [alarm])), event(component('VALARM', [timezone()])),
    timezone('Synthetic/Custom', hidden), timezone('Synthetic/Custom', nested),
    timezone('Synthetic/Custom', alarm), timezone('Synthetic/Custom', timezone()),
    timezone('Synthetic/Custom', component('STANDARD', [hidden])),
    timezone('Synthetic/Custom', component('DAYLIGHT', [nested])),
    timezone('Synthetic/Custom', component('STANDARD', [observance('DAYLIGHT')])),
  ]) assert.throws(() => guard(calendar(event(), part)));
  assert.throws(() => assertCalendarResourceIdentity(calendar(business('VJOURNAL', 'synthetic', [alarm])),
    { kind: 'VJOURNAL', uid: 'synthetic' }));
});

test('nested business identities cannot masquerade as valid matching businesses', () => {
  for (const hidden of [event(), business('VEVENT', 'other'), business('VTODO')]) {
    for (const wrapper of [component('VALARM', [hidden]),
      timezone('Synthetic/Custom', component('STANDARD', [hidden]))]) {
      assert.throws(() => guard(calendar(event(wrapper))));
      assert.throws(() => guard(calendar(wrapper, event())));
    }
  }
  for (const property of ['UID:other', 'RECURRENCE-ID:20261102T090000Z']) {
    assert.throws(() => guard(calendar(timezone('Synthetic/Custom', property), event())));
    assert.throws(() => guard(calendar(timezone('Synthetic/Custom', component('STANDARD', [property])), event())));
  }
  assert.throws(() => guard(calendar(event(component('VALARM', ['RECURRENCE-ID:20261102T090000Z'])))));
});

test('malformed framing fails even when a matching component has already been parsed', () => {
  const valid = calendar(event());
  for (const raw of [
    valid.replace('END:VEVENT', 'END:VTODO'), valid.replace('END:VEVENT\r\n', ''),
    valid.replace('END:VCALENDAR\r\n', ''), valid + valid,
    ' orphan\r\n' + valid, 'UID:outside\r\n' + valid,
    valid.replace('BEGIN:VEVENT', 'BEGIN;X-P=bad:VEVENT'),
    valid.replace('BEGIN:VEVENT', 'item.BEGIN:VEVENT'),
    valid.replace('END:VEVENT', 'END;X-P=bad:VEVENT'),
    valid.replace('END:VEVENT', 'END:VEVENT\r\nEND:VEVENT'),
    valid.replace('UID:synthetic', 'UID;X-P="unterminated:synthetic'),
    valid.replace('UID:synthetic', 'UID:synthetic\rbroken'),
    valid.replace('UID:synthetic', 'UID:synthetic\r\nBROKEN'),
    valid + 'UID:outside\r\n',
  ]) assert.throws(() => guard(raw));
});

test('missing, repeated, empty or undecodable UID and repeated recurrence properties fail', () => {
  for (const uid of ['', 'UID:', 'UID:synthetic\r\nUID:synthetic', 'UID:synthetic\r\nitem.UID:other',
    'UID:bad\\q', 'UID:bad\\', 'UID;VALUE=URI:synthetic', 'UID;VALUE=TEXT;VALUE=TEXT:synthetic',
    'UID;ENCODING=b:synthetic', 'UID;CHARSET=ISO-8859-1:synthetic', 'UID:bad\u0000', 'UID:bad\ud800']) {
    assert.throws(() => guard(calendar(component('VEVENT', uid ? [uid] : []))));
  }
  assert.throws(() => guard(calendar(event('RECURRENCE-ID:20261102T090000Z', 'RECURRENCE-ID:20261103T090000Z'))));
});

test('duplicate masters and semantic exception identities cannot be disguised by metadata or parameters', () => {
  assert.throws(() => guard(calendar(event(), event('SEQUENCE:999'))), /Duplicate/);
  const pairs = [
    ['RECURRENCE-ID:20261102T090000Z', 'RECURRENCE-ID;VALUE=date-time:20261102t090000z'],
    ['RECURRENCE-ID:20261102T090000Z', 'RECURRENCE-ID;RANGE=THISANDFUTURE:20261102T090000Z'],
    ['RECURRENCE-ID;VALUE=DATE:20261102', 'RECURRENCE-ID;VALUE=date;X-VENDOR=opaque:20261102'],
    ['RECURRENCE-ID;TZID=America/New_York:20261102T090000', 'RECURRENCE-ID:20261102T140000Z'],
    ['RECURRENCE-ID;TZID=UTC:20261102T090000', 'RECURRENCE-ID:20261102T090000Z'],
    ['RECURRENCE-ID;TZID="Synthetic/Custom":20261102T090000',
      'RECURRENCE-ID;VALUE=DATE-TIME;RANGE=THISANDFUTURE;TZID=Synthetic/Custom:20261102T090000'],
    ['RECURRENCE-ID:20261102T090000', 'RECURRENCE-ID:20261102\r\n T090000'],
  ];
  for (const [one, two] of pairs) {
    for (const parts of [[one, two], [two, one]]) {
      assert.throws(() => guard(calendar(...parts.map(id => exception(id, 'SEQUENCE:7')))), /Duplicate/);
    }
  }
});

test('malformed or ambiguous recurrence identity parameters and values fail explicitly', () => {
  for (const id of [
    'RECURRENCE-ID:', 'RECURRENCE-ID:20261102', 'RECURRENCE-ID:20260230T090000Z',
    'RECURRENCE-ID:20261102T090000Z,20261103T090000Z',
    'RECURRENCE-ID;VALUE=PERIOD:20261102T090000Z/PT1H',
    'RECURRENCE-ID;VALUE=TEXT:20261102T090000Z',
    'RECURRENCE-ID;VALUE=DATE;VALUE=DATE:20261102',
    'RECURRENCE-ID;VALUE=DATE,DATE:20261102', 'RECURRENCE-ID;VALUE=DATE:20261102T090000Z',
    'RECURRENCE-ID;VALUE=DATE;TZID=UTC:20261102',
    'RECURRENCE-ID;TZID=UTC:20261102T090000Z',
    'RECURRENCE-ID;TZID="":20261102T090000',
    'RECURRENCE-ID;TZID=UTC;TZID=UTC:20261102T090000',
    'RECURRENCE-ID;TZID=UTC,UTC:20261102T090000',
    'RECURRENCE-ID;ENCODING=b:20261102T090000Z',
    'RECURRENCE-ID;CHARSET=UTF-8:20261102T090000Z',
    'RECURRENCE-ID;RANGE=:20261102T090000Z',
    'RECURRENCE-ID;RANGE=UNKNOWN:20261102T090000Z',
    'RECURRENCE-ID;RANGE=THISANDFUTURE;RANGE=THISANDFUTURE:20261102T090000Z',
    'RECURRENCE-ID;TZID=America/New_York:20260308T023000',
    'RECURRENCE-ID;TZID=America/New_York:20261101T013000',
  ]) assert.throws(() => guard(calendar(exception(id))), id);
});

test('incomparable recurrence clock domains reject instead of assuming a timezone or aliases', () => {
  for (const ids of [
    ['RECURRENCE-ID;VALUE=DATE:20261102', 'RECURRENCE-ID:20261103T090000Z'],
    ['RECURRENCE-ID:20261102T090000', 'RECURRENCE-ID:20261103T090000Z'],
    ['RECURRENCE-ID;TZID=Synthetic/Custom:20261102T090000', 'RECURRENCE-ID:20261103T090000Z'],
    ['RECURRENCE-ID;TZID=Synthetic/Custom:20261102T090000', 'RECURRENCE-ID;TZID=Synthetic/Other:20261103T090000'],
  ]) assert.throws(() => guard(calendar(...ids.map(id => exception(id)))), /Incomparable/);
});

test('timezone identifiers must be unique, nonempty and decodable without rewriting observance rules', () => {
  for (const zone of [
    component('VTIMEZONE'), timezone(''), timezone('one', 'TZID:two'), timezone('bad\\q'),
    timezone('one').replace('TZID:one', 'TZID;VALUE=URI:one'),
  ]) assert.throws(() => guard(calendar(zone, event())));
  assert.throws(() => guard(calendar(timezone('Custom,Zone'), timezone('Custom\\,Zone'), event())));
  assert.doesNotThrow(() => guard(calendar(timezone('one'), timezone('two'), event())));
});

test('guard errors never include synthetic private identities, unknown component names or source values', () => {
  const marker = 'SYNTHETIC_PRIVATE_MARKER';
  for (const raw of [calendar(business('VEVENT', marker)), calendar(event(component(marker))),
    calendar(exception(`RECURRENCE-ID:${marker}`)), calendar(event(`UID:${marker}`)),
    calendar(timezone(marker, `UID:${marker}`), event())]) {
    assert.throws(() => guard(raw), error => error instanceof Error && !error.message.includes(marker));
  }
});
