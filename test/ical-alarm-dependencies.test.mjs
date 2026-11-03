import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCalendarComponent, parseCalendar, updateCalendarComponent, updateEventSummary } from '../dist/ical/index.js';

const start = 'DTSTART:20261103T090000Z';
const end = 'DTEND:20261103T100000Z';
const due = 'DUE:20261103T100000Z';
const duration = 'DURATION:PT1H';
const alarm = trigger => `BEGIN:VALARM\r\nACTION:DISPLAY\r\n${trigger}\r\nDESCRIPTION:Synthetic\r\nEND:VALARM\r\n`;
const relativeStart = alarm('TRIGGER:-PT15M');
const relativeEnd = alarm('TRIGGER;RELATED=END:-PT15M');
const absolute = alarm('TRIGGER;VALUE=DATE-TIME:20261103T080000Z');
const build = (kind, properties, trigger) => buildCalendarComponent({
  kind, uid: 'synthetic', summary: 'before', properties, alarms: [trigger],
});

test('relative START alarms require DTSTART, including the default relation', () => {
  for (const trigger of [relativeStart, alarm('TRIGGER;RELATED=START:PT15M')]) {
    for (const properties of [[], [due]]) {
      assert.throws(() => build('VTODO', properties, trigger), /TRIGGER.*DTSTART/);
    }
    for (const kind of ['VEVENT', 'VTODO']) {
      for (const property of [start, 'DTSTART;VALUE=DATE:20261103']) {
        assert.equal(parseCalendar(build(kind, [property], trigger)).components[0].alarms.length, 1);
      }
    }
  }
});

test('relative END alarms require explicit end/due or start plus duration', () => {
  for (const kind of ['VEVENT', 'VTODO']) {
    for (const properties of [[start], ['DTSTART;VALUE=DATE:20261103']]) {
      assert.throws(() => build(kind, properties, relativeEnd), /TRIGGER.*(DTEND|DUE|DURATION)/);
    }
    for (const properties of [[start, kind === 'VEVENT' ? end : due], [start, duration],
      ['DTSTART;VALUE=DATE:20261103', 'DURATION:P1D']]) {
      assert.equal(parseCalendar(build(kind, properties, relativeEnd)).components[0].alarms.length, 1);
    }
  }
  assert.throws(() => build('VTODO', [], relativeEnd), /TRIGGER/);
  assert.equal(parseCalendar(build('VTODO', [due], relativeEnd)).components[0].alarms.length, 1);
});

test('actual edits cannot orphan stored relative alarms; simultaneous repairs succeed', () => {
  for (const [kind, properties, trigger, removed] of [
    ['VTODO', [start], relativeStart, 'DTSTART'],
    ['VTODO', [start, due], relativeEnd, 'DUE'],
    ['VEVENT', [start, end], relativeEnd, 'DTEND'],
    ['VTODO', [start, duration], relativeEnd, 'DURATION'],
    ['VEVENT', [start, duration], relativeEnd, 'DURATION'],
  ]) {
    const raw = build(kind, properties, trigger);
    const selector = { kind, uid: 'synthetic' };
    assert.throws(() => updateCalendarComponent(raw, selector, { removeProperties: [removed] }), /TRIGGER/);
    for (const alarms of [[], [absolute]]) {
      const repaired = updateCalendarComponent(raw, selector, { removeProperties: [removed], alarms });
      assert.equal(parseCalendar(repaired).components[0].alarms.length, alarms.length);
    }
    if (removed !== 'DTSTART') {
      assert.doesNotThrow(() => updateCalendarComponent(raw, selector, {
        removeProperties: [removed], properties: [removed === 'DURATION' ? (kind === 'VEVENT' ? end : due) : duration],
      }));
    }
  }
  const todo = build('VTODO', [start, due], relativeEnd);
  assert.doesNotThrow(() => updateCalendarComponent(todo, { kind: 'VTODO', uid: 'synthetic' }, { removeProperties: ['DTSTART'] }));
});

test('absolute alarms and loose reads/no-ops retain their existing behavior', () => {
  assert.doesNotThrow(() => build('VTODO', [], absolute));
  const valid = build('VEVENT', [start, end], relativeEnd);
  const invalid = valid.replace(end + '\r\n', '');
  const selector = { kind: 'VEVENT', uid: 'synthetic' };
  assert.equal(parseCalendar(invalid).components[0].alarms.length, 1);
  assert.equal(updateCalendarComponent(invalid, selector, {}), invalid);
  assert.throws(() => updateCalendarComponent(invalid, selector, { summary: 'after' }), /TRIGGER/);
  assert.equal(parseCalendar(updateEventSummary(invalid, { uid: 'synthetic' }, 'legacy')).components[0].summary, 'legacy');
});
