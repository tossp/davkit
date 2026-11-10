import test from 'node:test';
import assert from 'node:assert/strict';
import { updateCalendarComponent, parseCalendar } from '../dist/ical/index.js';

const component = (kind, lines) => [`BEGIN:${kind}`, 'UID:synthetic',
  'DTSTAMP:20261101T000000Z', ...lines, `END:${kind}`].join('\r\n');
const calendar = (...parts) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...parts, 'END:VCALENDAR', ''].join('\r\n');
const edit = (raw, changes, kind = 'VEVENT', recurrenceId) => updateCalendarComponent(raw,
  { kind, uid: 'synthetic', ...(recurrenceId === undefined ? {} : { recurrenceId }) }, changes);

test('time scalar edits preserve DATE, floating, UTC and TZID headers and all other bytes', () => {
  for (const [header, before, after] of [
    ['DTSTART;VALUE=DATE;X-KEEP="a,b"', '20261102', '20261103'],
    ['DTSTART;VALUE=DATE-TIME;X-KEEP=ok', '20261102T090000', '20261103T100000'],
    ['DTSTART;X-KEEP=ok', '20261102T090000Z', '20261103T100000Z'],
    ['dtstart;TZID="Asia/Shanghai";X-KEEP=ok', '20261102T090000', '20261103T100000'],
  ]) {
    const other = component('VTODO', ['SUMMARY:untouched']);
    const raw = calendar(component('VEVENT', [`${header}:${before}`, 'X-OPAQUE:folded\r\n continuation']), other);
    assert.equal(edit(raw, { start: after }), raw.replace(`${header}:${before}`, `${header}:${after}`));
    assert.equal(edit(raw, { start: before }), raw);
  }
});

test('identical native UTC strings retain accepted lowercase spelling and physical folds', () => {
  const raw = calendar(component('VEVENT', ['DTSTART;X-P=keep:20261102t0900\r\n 00z']));
  assert.equal(edit(raw, { start: '20261102t090000z' }), raw);
});

test('explicit UTC/zoned inputs convert to the original timezone without changing parameters', () => {
  const raw = calendar(component('VEVENT', ['DTSTART;TZID=America/New_York;X-P=keep:20260701T090000',
    'DTEND;VALUE=DATE-TIME:20260701T150000Z']));
  const updated = edit(raw, { start: { value: '20260701T140000Z' },
    end: { value: '20260701T170000', tzid: 'Europe/Berlin' } });
  assert.equal(updated, raw.replace('20260701T090000', '20260701T100000'));
  const winter = edit(raw, { start: { value: '20261102T140000Z' }, end: { value: '20261102T160000Z' } });
  assert.ok(winter.includes('DTSTART;TZID=America/New_York;X-P=keep:20261102T090000'));
  assert.ok(winter.includes('DTEND;VALUE=DATE-TIME:20261102T160000Z'));
});

test('todo start/due and journal date support explicit insertion and null removal', () => {
  const todo = calendar(component('VTODO', ['NOTE:untouched']));
  const inserted = edit(todo, { start: { value: '20261102T090000', tzid: 'Asia/Shanghai' },
    due: { value: '20261102T100000', tzid: 'Asia/Shanghai' } }, 'VTODO');
  assert.ok(inserted.includes('DTSTART;TZID=Asia/Shanghai:20261102T090000'));
  assert.ok(inserted.includes('DUE;TZID=Asia/Shanghai:20261102T100000'));
  assert.equal(edit(inserted, { start: null, due: null }, 'VTODO'), todo);
  const journal = calendar(component('VJOURNAL', []));
  const dated = edit(journal, { start: { value: '20261102', valueType: 'DATE' } }, 'VJOURNAL');
  assert.ok(dated.includes('DTSTART;VALUE=DATE:20261102'));
  assert.equal(edit(dated, { start: null }, 'VJOURNAL'), journal);
  assert.equal(edit(journal, { start: null }, 'VJOURNAL'), journal);
  const floating = edit(journal, { start: { value: '20261102T090000' } }, 'VJOURNAL');
  assert.ok(floating.includes('DTSTART:20261102T090000\r\n'));
});

test('precise kind UID and complete recurrence selection changes only an existing exception', () => {
  const a = 'RECURRENCE-ID;TZID=Europe/Berlin:20261103T090000';
  const b = 'RECURRENCE-ID;TZID=America/New_York:20261103T090000';
  const raw = calendar(component('VEVENT', ['DTSTART:20261102T090000Z']),
    component('VEVENT', [a, 'DTSTART:20261103T090000Z']),
    component('VEVENT', [b, 'DTSTART:20261103T090000Z']),
    component('VTODO', ['DTSTART:20261103T090000Z']));
  const updated = edit(raw, { start: '20261103T100000Z' }, 'VEVENT', a);
  assert.deepEqual(parseCalendar(updated).components.map(c => c.properties.find(p => p.name === 'DTSTART').rawValue),
    ['20261102T090000Z', '20261103T100000Z', '20261103T090000Z', '20261103T090000Z']);
  assert.throws(() => edit(raw, { start: '20261103T100000Z' }, 'VEVENT', '20261103T090000'));
  assert.throws(() => edit(raw, { start: '20261104T100000Z' }, 'VEVENT', '20261104T090000Z'));
  assert.throws(() => updateCalendarComponent(raw, { kind: 'VEVENT', uid: 'absent' }, { start: null }));
});

test('reject ambiguous/unsupported times, implicit forms, incompatible conversions and conflicting edits', () => {
  const raw = calendar(component('VEVENT', ['DTSTART;TZID=America/New_York:20261102T090000']));
  for (const changes of [
    { start: '20260308T023000' }, { start: '20261101T013000' },
    { start: { value: '20261101T053000Z' } }, { start: { value: '20261101T063000Z' } },
    { start: { value: '20261102T090000' } }, { start: { value: '20261102', valueType: 'DATE' } },
    { start: '' }, { start: null }, { due: null },
    { start: '20261103T090000', properties: ['DTSTART:20261103T090000Z'] },
    { start: null, removeProperties: ['DTSTART'] },
    { start: { value: '20261102T090000', tzid: 'Unknown/Zone' } },
  ]) assert.throws(() => edit(raw, changes), JSON.stringify(changes));
  assert.throws(() => edit(raw.replace('America/New_York', 'Unknown/Zone'), { start: '20261103T090000' }));
  assert.throws(() => edit(raw.replace('DTSTART;TZID=America/New_York:', 'DTSTART;TZID=A;TZID=B:'), { start: '20261103T090000' }));
  assert.throws(() => edit(raw.replace('DTSTART;TZID=America/New_York:', 'DTSTART;VALUE=INTEGER:'), { start: '20261103T090000' }));
  assert.throws(() => edit(raw.replace('DTSTART;TZID=America/New_York:20261102T090000',
    'DTSTART:20261102T090000Z\r\nDTSTART:20261102T100000Z'), { start: null }));
  for (const line of ['DTSTART;VALUE=DATE:20261102', 'DTSTART:20261102T090000']) {
    const local = calendar(component('VEVENT', [line]));
    assert.throws(() => edit(local, { start: { value: '20261102T090000Z' } }));
  }
  const todo = calendar(component('VTODO', []));
  assert.throws(() => edit(todo, { due: '20261102T090000Z' }, 'VTODO'));
  assert.throws(() => edit(todo, { end: null }, 'VTODO'));
});

test('final existing validation still governs end order, duration and alarm dependencies', () => {
  const raw = calendar(component('VEVENT', ['DTSTART:20261102T090000Z', 'DTEND:20261102T100000Z',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER;RELATED=END:-PT5M', 'END:VALARM']));
  assert.throws(() => edit(raw, { end: '20261102T090000Z' }));
  assert.throws(() => edit(raw, { start: '20261102T110000Z' }));
  assert.throws(() => edit(raw, { end: null }));
  assert.ok(edit(raw, { end: null, alarms: [] }).includes('DTSTART:20261102T090000Z'));
  assert.ok(edit(raw, { start: '20261103T090000Z', end: '20261103T100000Z' }).includes('DTEND:20261103T100000Z'));
});
