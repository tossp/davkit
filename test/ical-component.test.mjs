import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCalendarComponent, parseCalendar, updateCalendarComponent, updateEventSummary,
} from '../dist/ical/index.js';

const calendar = (...parts) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...parts, 'END:VCALENDAR', ''].join('\r\n');
const component = (kind, uid, extra = []) => [
  `BEGIN:${kind}`, `UID:${uid}`, 'DTSTAMP:20261101T000000Z', ...extra, `END:${kind}`,
].join('\r\n');
const event = (uid = 'event', extra = []) => component('VEVENT', uid, ['DTSTART:20261102T090000Z', ...extra]);
const selector = { kind: 'VEVENT', uid: 'event' };
const display = ['BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:Reminder', 'END:VALARM'].join('\r\n');
const first = raw => parseCalendar(raw).components[0];

// Synthetic coverage informed by dav-mcp c57f624 component identity/UID tests;
// upstream MIT notice is retained in THIRD_PARTY_NOTICES.md.
test('structure reading exposes all three kinds without validating business fields', () => {
  const zone = 'BEGIN:VTIMEZONE\r\nTZID:Custom/Zone\r\nX-RAW;X-P="a,b":keep\r\nEND:VTIMEZONE';
  const alarm = 'BEGIN:VALARM\r\nACTION:X-CUSTOM\r\nX-OPAQUE:untouched\r\nEND:VALARM';
  const raw = calendar(zone,
    event('prefix,suffix', ['DTEND:broken', 'SUMMARY;LANGUAGE=zh:第一行\\n第二行',
      'DESCRIPTION:broken\\q', 'X-GROUP.X-TEST;X-P="a,b",c;X-N=one^ntwo:opaque', alarm]),
    component('VTODO', 'todo', ['PRIORITY:broken', 'STATUS:broken']),
    component('VJOURNAL', 'journal', ['DTSTART:not-a-date']));
  const parsed = parseCalendar(raw);
  assert.equal(parsed.raw, raw);
  assert.deepEqual(parsed.components.map(value => value.kind), ['VEVENT', 'VTODO', 'VJOURNAL']);
  assert.equal(parsed.components[0].uid, 'prefix,suffix');
  assert.equal(parsed.components[0].summary, '第一行\n第二行');
  assert.equal(parsed.components[0].description, 'broken\\q');
  assert.equal(parsed.components[0].recurrenceId, null);
  assert.deepEqual(parsed.timezones, [zone + '\r\n']);
  assert.equal(parsed.components[0].alarms[0].raw, alarm + '\r\n');
  const property = parsed.components[0].properties.find(value => value.name === 'X-TEST');
  assert.equal(property.group, 'X-GROUP');
  assert.deepEqual(property.parameters, { 'X-P': ['a,b', 'c'], 'X-N': ['one\ntwo'] });
  assert.equal(property.rawValue, 'opaque');
  assert.ok(property.raw.endsWith('\r\n'));
});

test('UID is complete nonempty scalar TEXT with one valid identity', () => {
  for (const [line, uid] of [
    ['UID:prefix,suffix', 'prefix,suffix'], ['UID:prefix,', 'prefix,'],
    ['UID;VALUE=text:prefix\\,suffix\\;end\\\\tail', 'prefix,suffix;end\\tail'],
  ]) {
    const raw = calendar(event().replace('UID:event', line));
    assert.equal(first(raw).uid, uid);
    assert.equal(first(updateCalendarComponent(raw, { kind: 'VEVENT', uid }, { summary: 'after' })).uid, uid);
    assert.throws(() => updateCalendarComponent(raw, { kind: 'VEVENT', uid: 'prefix' }, { summary: 'wrong' }));
  }
  for (const replacement of ['UID:', 'UID:bad\\q', 'UID:bad\\', 'UID;VALUE=INTEGER:7', 'UID:event\r\nUID:other']) {
    assert.throws(() => parseCalendar(calendar(event().replace('UID:event', replacement))));
  }
  assert.throws(() => parseCalendar(calendar(event().replace('UID:event\r\n', ''))));
  assert.throws(() => parseCalendar('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:unclosed'));
  assert.throws(() => parseCalendar(calendar(event('event', ['RECURRENCE-ID:x', 'RECURRENCE-ID:y']))));
});

test('build all supported kinds with escaping, explicit date types and default metadata', () => {
  for (const kind of ['VEVENT', 'VTODO', 'VJOURNAL']) {
    const raw = buildCalendarComponent({
      kind, uid: 'uid,semicolon;slash\\', summary: '中文,分号;\n' + 'Long '.repeat(40),
      properties: kind === 'VEVENT' ? ['DTSTART;VALUE=DATE:20261102', 'DURATION:P1D']
        : kind === 'VTODO' ? ['DUE;VALUE=DATE:20261102', 'PRIORITY:5', 'STATUS:NEEDS-ACTION']
          : ['DTSTART;VALUE=DATE:20261102', 'STATUS:FINAL'],
    });
    const value = first(raw);
    assert.equal(value.kind, kind);
    assert.equal(value.uid, 'uid,semicolon;slash\\');
    assert.ok(value.summary.startsWith('中文,分号;\n'));
    assert.match(raw, /VERSION:2\.0\r\nPRODID:/);
    assert.match(raw, /DTSTAMP:\d{8}T\d{6}Z\r\n/);
    assert.equal(value.properties.filter(value => value.name === 'DTSTAMP').length, 1);
    assert.ok(raw.includes('\r\n '));
  }
  const raw = buildCalendarComponent({ kind: 'VTODO', properties: ['DTSTAMP:20261101T000000Z'] });
  assert.match(first(raw).uid, /^[0-9a-f-]{36}$/);
  assert.equal(first(raw).properties.find(value => value.name === 'DTSTAMP').value, '20261101T000000Z');
  assert.equal(first(buildCalendarComponent({ kind: 'VJOURNAL' })).summary, null);
});

test('new writes require one DTSTAMP for every kind without changing loose reads or no-ops', () => {
  for (const kind of ['VEVENT', 'VTODO', 'VJOURNAL']) {
    const select = { kind, uid: 'stamp-test' };
    const raw = buildCalendarComponent({ kind, uid: select.uid, summary: 'before',
      properties: kind === 'VEVENT' ? ['DTSTART:20261102T090000Z'] : [] });
    assert.throws(() => updateCalendarComponent(raw, select, { removeProperties: ['DTSTAMP'] }), /DTSTAMP/);
    const missing = raw.replace(/DTSTAMP:[^\r\n]+\r\n/, '');
    assert.equal(first(missing).summary, 'before');
    assert.equal(updateCalendarComponent(missing, select, {}), missing);
    assert.equal(updateCalendarComponent(missing, select, { summary: 'before', removeProperties: ['DTSTAMP'] }), missing);
    assert.throws(() => updateCalendarComponent(missing, select, { summary: 'after' }), /DTSTAMP/);
    const stamp = 'DTSTAMP:20261031T120000Z';
    const repaired = updateCalendarComponent(missing, select, { summary: 'after', properties: [stamp] });
    assert.deepEqual(first(repaired).properties.filter(value => value.name === 'DTSTAMP').map(value => value.rawValue), ['20261031T120000Z']);
    assert.ok(updateCalendarComponent(repaired, select, { summary: 'later' }).includes(stamp + '\r\n'));
    const duplicate = repaired.replace(stamp, stamp + '\r\nDTSTAMP:20261101T000000Z');
    assert.equal(updateCalendarComponent(duplicate, select, {}), duplicate);
    assert.throws(() => updateCalendarComponent(duplicate, select, { summary: 'changed' }), /DTSTAMP/);
    assert.equal(first(updateCalendarComponent(duplicate, select, { properties: [stamp] })).properties.filter(value => value.name === 'DTSTAMP').length, 1);
    if (kind === 'VEVENT') assert.equal(first(updateEventSummary(missing, { uid: select.uid }, 'legacy')).summary, 'legacy');
  }
  const missingSibling = calendar(event('event', ['SUMMARY:before']),
    component('VTODO', 'todo').replace('DTSTAMP:20261101T000000Z\r\n', ''));
  assert.throws(() => updateCalendarComponent(missingSibling, selector, { summary: 'after' }), /DTSTAMP/);
  const repaired = updateCalendarComponent(missingSibling, { kind: 'VTODO', uid: 'todo' },
    { properties: ['DTSTAMP:20261101T000000Z'] });
  assert.equal(first(updateCalendarComponent(repaired, selector, { summary: 'after' })).summary, 'after');
});

test('explicit DTEND must follow DTSTART while omitted-end behavior and legacy edits stay unchanged', () => {
  for (const [start, equalEnd, laterEnd] of [
    ['DTSTART;VALUE=DATE:20261102', 'DTEND;VALUE=DATE:20261102', 'DTEND;VALUE=DATE:20261103'],
    ['DTSTART:20261102T090000Z', 'DTEND:20261102T090000Z', 'DTEND:20261102T100000Z'],
    ['DTSTART:20261102T090000', 'DTEND:20261102T090000', 'DTEND:20261102T100000'],
  ]) {
    assert.throws(() => buildCalendarComponent({ kind: 'VEVENT', properties: [start, equalEnd] }), /DTEND/);
    const omitted = buildCalendarComponent({ kind: 'VEVENT', uid: 'event', summary: 'before', properties: [start] });
    assert.equal(first(omitted).properties.some(value => value.name === 'DTEND'), false);
    const changed = updateCalendarComponent(omitted, selector, { summary: 'after' });
    assert.equal(first(changed).properties.some(value => value.name === 'DTEND'), false);
    assert.throws(() => updateCalendarComponent(omitted, selector, { properties: [equalEnd] }), /DTEND/);
    const valid = updateCalendarComponent(omitted, selector, { properties: [laterEnd] });
    assert.throws(() => updateCalendarComponent(valid, selector, { properties: [equalEnd] }), /DTEND/);
    assert.equal(first(updateCalendarComponent(valid, selector, { removeProperties: ['DTEND'] })).properties.some(value => value.name === 'DTEND'), false);
    const equal = calendar(component('VEVENT', 'event', [start, equalEnd, 'SUMMARY:before']));
    assert.equal(first(equal).summary, 'before');
    assert.equal(updateCalendarComponent(equal, selector, {}), equal);
    assert.throws(() => updateCalendarComponent(equal, selector, { summary: 'after' }), /DTEND/);
    assert.equal(first(updateCalendarComponent(equal, selector, { properties: [laterEnd] })).properties.find(value => value.name === 'DTEND').rawValue, laterEnd.split(':').at(-1));
    assert.equal(first(updateEventSummary(equal, { uid: 'event' }, 'legacy')).summary, 'legacy');
  }
});

test('creation rejects known invalid time, status, priority and identity constraints', () => {
  const invalid = [
    ['VEVENT', []], ['VEVENT', ['DTSTART:20261102']],
    ['VEVENT', ['DTSTART:20260230T090000Z']],
    ['VEVENT', ['DTSTART:20261102T090000Z', 'DTEND:20261102T080000Z']],
    ['VEVENT', ['DTSTART:20261102T090000Z', 'DTEND:20261102T100000Z', 'DURATION:PT1H']],
    ['VEVENT', ['DTSTART;VALUE=DATE:20261102', 'DTEND:20261103T000000Z']],
    ['VEVENT', ['DTSTART;VALUE=DATE:20261102', 'DURATION:PT1H']],
    ['VEVENT', ['DTSTART:20261102T090000Z', 'DURATION:-PT1H']],
    ['VEVENT', ['DTSTART:20261102T090000Z', 'DURATION:PT0S']],
    ['VTODO', ['SUMMARY;VALUE=INTEGER:7']], ['VJOURNAL', ['DESCRIPTION;VALUE=URI:https://example.invalid']],
    ['VEVENT', ['DTSTART:20261102T090000Z', 'STATUS:COMPLETED']],
    ['VTODO', ['PRIORITY:10']], ['VTODO', ['PRIORITY:1.5']], ['VTODO', ['STATUS:CONFIRMED']],
    ['VTODO', ['DTSTART;VALUE=DATE:20261102', 'DUE:20261103T000000Z']],
    ['VTODO', ['DTSTART:20261102T090000Z', 'DUE:20261102T080000Z']],
    ['VTODO', ['DTSTART:20261102T090000Z', 'DUE:20261102T090000Z']],
    ['VTODO', ['DURATION:PT1H']],
    ['VTODO', ['DTSTART:20261102T090000Z', 'DUE:20261102T100000Z', 'DURATION:PT1H']],
    ['VTODO', ['PERCENT-COMPLETE:101']], ['VTODO', ['COMPLETED:20261102T090000']],
    ['VJOURNAL', ['STATUS:CONFIRMED']], ['VJOURNAL', ['DTSTART;VALUE=DATE:20260230']],
    ['VJOURNAL', ['DTEND;VALUE=DATE:20261102']], ['VJOURNAL', ['DURATION:P1D']],
    ['VTODO', ['DTSTAMP:20261102T090000']], ['VTODO', ['UID:injected']],
    ['VTODO', ['RECURRENCE-ID:20261102T090000Z']], ['VTODO', ['BEGIN:VEVENT']],
    ['VTODO', ['X:ok\r\nEND:VTODO']], ['VTODO', ['X:"bad\u0000']],
  ];
  for (const [kind, props] of invalid) {
    assert.throws(() => buildCalendarComponent({ kind, properties: props }), `${kind}: ${props}`);
  }
  assert.throws(() => buildCalendarComponent({ kind: 'UNKNOWN' }));
  assert.throws(() => buildCalendarComponent({ kind: 'VTODO', uid: '' }));
  assert.throws(() => buildCalendarComponent({ kind: 'VTODO', summary: 'one', properties: ['SUMMARY:two'] }));
});

test('generic edits preserve parameters, raw siblings, unknown nested components and metadata', () => {
  const unknown = 'BEGIN:X-PRIVATE\r\nSUMMARY:never touch\r\nEND:X-PRIVATE';
  const zone = 'BEGIN:VTIMEZONE\r\nTZID:X-Custom\r\nEND:VTIMEZONE';
  const sibling = component('VTODO', 'sibling', ['SUMMARY:Sibling']);
  const existingAlarm = 'BEGIN:VALARM\r\nACTION:X-LEGACY\r\nX-RAW:data\r\nEND:VALARM';
  const raw = calendar(zone, event('event', [
    'SUMMARY;LANGUAGE=zh;ALTREP="https://example.invalid/s":Before', 'DESCRIPTION;LANGUAGE=en:Description',
    'LOCATION;LANGUAGE=en:Here', 'STATUS;X-P=keep:CONFIRMED', 'SEQUENCE:4', 'LAST-MODIFIED:20261031T120000Z',
    'X-MULTI:a', 'X-MULTI:b', 'X-UNKNOWN;X-P="a,b":folded\r\n continuation', unknown, existingAlarm,
  ]), sibling);
  const updated = updateCalendarComponent(raw, selector, {
    summary: 'After,\nnew', description: 'Changed', location: null, status: 'CANCELLED',
    properties: ['X-MULTI;X-P=1:new-a', 'X-MULTI:new-b', 'X-ADDED:yes'],
  });
  const parsed = first(updated);
  assert.equal(parsed.summary, 'After,\nnew');
  assert.equal(parsed.description, 'Changed');
  assert.equal(parsed.location, null);
  assert.equal(parsed.status, 'CANCELLED');
  for (const text of [zone, sibling, unknown, existingAlarm, 'SEQUENCE:4', 'LAST-MODIFIED:20261031T120000Z',
    'X-UNKNOWN;X-P="a,b":folded\r\n continuation']) assert.ok(updated.includes(text), text);
  assert.ok(updated.includes('SUMMARY;LANGUAGE=zh;ALTREP="https://example.invalid/s":After\\,\\nnew'));
  assert.ok(updated.includes('DESCRIPTION;LANGUAGE=en:Changed'));
  assert.ok(updated.includes('STATUS;X-P=keep:CANCELLED'));
  assert.deepEqual(parsed.properties.filter(value => value.name === 'X-MULTI').map(value => value.value), ['new-a', 'new-b']);
  const removed = updateCalendarComponent(updated, selector, { removeProperties: ['x-multi', 'X-ADDED'], summary: null });
  assert.equal(first(removed).summary, null);
  assert.equal(first(removed).properties.some(value => ['X-MULTI', 'X-ADDED'].includes(value.name)), false);
});

test('edits cover todo/journal, keep first text parameter, and no-op returns bytes unchanged', () => {
  for (const kind of ['VTODO', 'VJOURNAL']) {
    const raw = calendar(component(kind, kind, ['SUMMARY;LANGUAGE=zh:old', 'X-DATA:folded\r\n continuation'])).replaceAll('\r\n', '\n');
    const select = { kind, uid: kind };
    assert.equal(updateCalendarComponent(raw, select, {}), raw);
    assert.equal(updateCalendarComponent(raw, select, { summary: 'old', removeProperties: ['X-MISSING'] }), raw);
    assert.equal(updateCalendarComponent(raw, select, { properties: ['X-DATA:foldedcontinuation'] }), raw);
    const updated = updateCalendarComponent(raw, select, { summary: 'new', description: 'created', status: kind === 'VTODO' ? 'COMPLETED' : 'FINAL' });
    assert.ok(updated.includes('SUMMARY;LANGUAGE=zh:new\n'));
    assert.ok(updated.includes('X-DATA:folded\n continuation'));
    assert.equal(first(updated).description, 'created');
  }
  const raw = calendar(component('VJOURNAL', 'journal', ['DESCRIPTION;LANGUAGE=en:one', 'DESCRIPTION;LANGUAGE=zh:two']));
  const updated = updateCalendarComponent(raw, { kind: 'VJOURNAL', uid: 'journal' }, { description: 'after' });
  assert.ok(updated.includes('DESCRIPTION;LANGUAGE=en:after\r\nDESCRIPTION;LANGUAGE=zh:two'));
});

test('selection requires exact identity and reports ambiguity instead of choosing SEQUENCE', () => {
  const override = id => event('event', [id, 'SUMMARY:Override']);
  const a = 'RECURRENCE-ID;TZID=Europe/Berlin:20261103T090000';
  const b = 'RECURRENCE-ID;TZID=America/New_York:20261103T090000';
  const raw = calendar(event('event', ['SUMMARY:Master']), override(a), override(b));
  assert.equal(first(updateCalendarComponent(raw, selector, { summary: 'new master' })).summary, 'new master');
  assert.throws(() => updateCalendarComponent(raw, { ...selector, recurrenceId: '20261103T090000' }, { summary: 'ambiguous' }));
  const changed = updateCalendarComponent(raw, { ...selector, recurrenceId: a }, { summary: 'only Berlin' });
  assert.deepEqual(parseCalendar(changed).components.map(value => value.summary), ['Master', 'only Berlin', 'Override']);
  assert.equal(parseCalendar(changed).components[1].recurrenceId, a);
  assert.throws(() => updateCalendarComponent(calendar(override(a)), selector, {}));
  assert.throws(() => updateCalendarComponent(calendar(event(), event('event', ['SEQUENCE:999'])), selector, {}));
  assert.throws(() => updateCalendarComponent(raw, { ...selector, uid: 'missing' }, {}));
  const range = calendar(override('RECURRENCE-ID;RANGE=THISANDFUTURE:20261103T090000Z'));
  assert.ok(first(range).recurrenceId.includes('RANGE'));
  assert.throws(() => updateCalendarComponent(range, { ...selector, recurrenceId: '20261103T090000Z' }, { summary: 'no' }));
  assert.equal(first(updateEventSummary(range, { uid: 'event', recurrenceId: '20261103T090000Z' }, 'legacy')).summary, 'legacy');
});

test('protected identities, structural injection and contradictory modifications are rejected', () => {
  const raw = calendar(event('event', ['SUMMARY:before']));
  for (const edit of [
    { properties: ['UID:new'] }, { properties: ['item.UID:new'] }, { removeProperties: ['UID'] },
    { properties: ['RECURRENCE-ID:20261103T090000Z'] }, { removeProperties: ['RECURRENCE-ID'] },
    { properties: ['END:VEVENT'] }, { properties: ['X:one\nBEGIN:VEVENT'] },
    { removeProperties: ['X;X-P=bad'] }, { summary: 'one', properties: ['SUMMARY:two'] },
    { description: null, removeProperties: ['DESCRIPTION'] }, { status: 'CANCELLED', properties: ['STATUS:CONFIRMED'] },
    { properties: ['X:one'], removeProperties: ['x'] }, { summary: 'bad\u0000' },
  ]) assert.throws(() => updateCalendarComponent(raw, selector, edit), JSON.stringify(edit));
});

test('writes validate final whole resource and explicit repairs remain possible', () => {
  const raw = calendar(event('event', ['SUMMARY:before']), component('VTODO', 'todo', ['PRIORITY:broken']));
  assert.equal(parseCalendar(raw).components.length, 2);
  assert.throws(() => updateCalendarComponent(raw, selector, { summary: 'must fail because sibling is invalid' }));
  const repaired = updateCalendarComponent(raw, { kind: 'VTODO', uid: 'todo' }, { properties: ['PRIORITY:5'] });
  assert.equal(first(updateCalendarComponent(repaired, selector, { summary: 'now valid' })).summary, 'now valid');
  const broken = calendar(component('VEVENT', 'event', ['DTSTART:broken', 'SUMMARY:old']));
  assert.equal(first(broken).summary, 'old');
  assert.equal(first(updateCalendarComponent(broken, selector, { properties: ['DTSTART;VALUE=DATE:20261102'] })).summary, 'old');
  const valid = calendar(event());
  for (const edit of [
    { removeProperties: ['DTSTART'] }, { properties: ['DTSTART:20261102'] },
    { properties: ['DTEND:20261102T080000Z'] }, { status: 'FINAL' }, { properties: ['PRIORITY:-1'] },
    { properties: ['DTEND:20261102T100000Z', 'DURATION:PT1H'] },
  ]) assert.throws(() => updateCalendarComponent(valid, selector, edit));
});

test('alarms are kept, replaced or cleared only when explicitly requested', () => {
  const unknown = 'BEGIN:VALARM\r\nACTION:X-UNKNOWN\r\nX-ONLY:opaque\r\nEND:VALARM';
  const raw = calendar(event('event', ['SUMMARY:before', unknown]));
  assert.equal(first(updateCalendarComponent(raw, selector, { summary: 'after' })).alarms[0].raw, unknown + '\r\n');
  const replaced = updateCalendarComponent(raw, selector, { alarms: [display, display.replace('-PT15M', '-P1D')], summary: 'after' });
  assert.equal(first(replaced).alarms.length, 2);
  assert.equal(first(updateCalendarComponent(replaced, selector, { alarms: [] })).alarms.length, 0);
  for (const kind of ['VEVENT', 'VTODO']) {
    const built = buildCalendarComponent({ kind, properties: kind === 'VEVENT' ? ['DTSTART:20261102T090000Z'] : [], alarms: [display] });
    assert.equal(first(built).alarms.length, 1);
  }
  const journal = calendar(component('VJOURNAL', 'journal', [unknown]));
  const js = { kind: 'VJOURNAL', uid: 'journal' };
  assert.equal(first(updateCalendarComponent(journal, js, { summary: 'keep' })).alarms.length, 1);
  assert.equal(first(updateCalendarComponent(journal, js, { alarms: [] })).alarms.length, 0);
  assert.throws(() => updateCalendarComponent(journal, js, { alarms: [display] }));
  assert.throws(() => buildCalendarComponent({ kind: 'VJOURNAL', alarms: [display] }));
});

test('new alarm input validates boundaries, action, trigger and DISPLAY requirements', () => {
  const invalid = [
    display.replace('ACTION:DISPLAY\r\n', ''), display.replace('TRIGGER:-PT15M\r\n', ''),
    display.replace('ACTION:DISPLAY', 'ACTION;VALUE=INTEGER:DISPLAY'),
    display.replace('DESCRIPTION:Reminder\r\n', ''), display.replace('-PT15M', 'broken'),
    display.replace('TRIGGER:-PT15M', 'TRIGGER;VALUE=DATE:20261102'),
    display.replace('TRIGGER:-PT15M', 'TRIGGER;VALUE=DATE-TIME:20261102T090000'),
    display.replace('TRIGGER:-PT15M', 'TRIGGER;RELATED=OTHER:-PT15M'),
    display.replace('TRIGGER:-PT15M', 'TRIGGER;TZID=UTC:-PT15M'),
    display.replace('END:VALARM', 'REPEAT:2\r\nEND:VALARM'),
    display.replace('END:VALARM', 'DURATION:PT0S\r\nREPEAT:2\r\nEND:VALARM'),
    display.replace('END:VALARM', 'BEGIN:X-NESTED\r\nEND:X-NESTED\r\nEND:VALARM'),
    display + '\r\nBEGIN:VEVENT\r\nUID:injected\r\nEND:VEVENT',
  ];
  for (const alarm of invalid) {
    assert.throws(() => buildCalendarComponent({ kind: 'VTODO', alarms: [alarm] }), alarm);
    assert.throws(() => updateCalendarComponent(calendar(event()), selector, { alarms: [alarm] }), alarm);
  }
  const absolute = display.replace('TRIGGER:-PT15M', 'TRIGGER;VALUE=DATE-TIME:20261102T090000Z');
  assert.equal(first(buildCalendarComponent({ kind: 'VTODO', alarms: [absolute] })).alarms.length, 1);
});
