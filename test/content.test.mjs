import test from 'node:test';
import assert from 'node:assert/strict';
import { updateEventSummary } from '../dist/ical/index.js';
import { updateContactName } from '../dist/vcard/index.js';

const crlf = lines => lines.join('\r\n') + '\r\n';
const event = (uid, title = 'old', extra = []) => crlf([
  'BEGIN:VEVENT', `UID:${uid}`, ...extra, `SUMMARY:${title}`, 'END:VEVENT',
]);
const calendar = (...events) => crlf(['BEGIN:VCALENDAR', 'VERSION:2.0']) +
  events.join('') + 'END:VCALENDAR\r\n';
const card = (version = '4.0', fn = 'FN:old') => crlf([
  'BEGIN:VCARD', `VERSION:${version}`, fn, 'N:Family;Given;;;', 'END:VCARD',
]);
const unfold = raw => raw.replace(/\r?\n[ \t]/g, '');
const decode = value => value.replace(/\\([\\,;nN])/g, (_, character) =>
  character === 'n' || character === 'N' ? '\n' : character);

function assertSafeFolding(raw) {
  for (const line of raw.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `overlong physical line: ${line}`);
    assert.equal(Buffer.from(line).toString('utf8'), line, 'fold split a Unicode character');
  }
}

test('event title changes preserve parameters, physical folding, alarms and other components', () => {
  const selected = crlf([
    'BEGIN:VEVENT', 'UID:fictional-event',
    'DTSTART;TZID=Example/Zone:20261102T090000',
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
    'SUMMARY;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":旧标', '\t题',
    'DESCRIPTION:a\\,b\\;c\\\\d\\nsecond',
    'X-UNKNOWN;LABEL="Office: Desk; Wing":opaque', ' folded unknown',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'SUMMARY:alarm title',
    'DESCRIPTION:alarm description', 'END:VALARM', 'END:VEVENT',
  ]);
  const timezone = crlf([
    'BEGIN:VTIMEZONE', 'TZID:Example/Zone', 'BEGIN:STANDARD',
    'DTSTART:19700101T000000', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0000',
    'END:STANDARD', 'END:VTIMEZONE',
  ]);
  const raw = calendar(timezone, selected, event('other', 'other title'), crlf([
    'BEGIN:VTODO', 'UID:fictional-event', 'SUMMARY:task title', 'END:VTODO',
  ]));
  const old = 'SUMMARY;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":旧标\r\n\t题\r\n';
  const edited = 'SUMMARY;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":新标题\r\n';
  assert.equal(updateEventSummary(raw, { uid: 'fictional-event' }, '新标题'), raw.replace(old, edited));
});

test('master and exception selection use UID and exact unfolded RECURRENCE-ID value', () => {
  const uid = 'synthetic\\,id';
  const master = event(uid, 'master');
  const exception = event(uid, 'exception', [
    'RECURRENCE-ID;TZID="Example:Zone";RANGE=THISANDFUTURE:202611', ' 02T090000',
  ]);
  const other = event(uid, 'second exception', ['RECURRENCE-ID;VALUE=DATE:20261103']);
  const raw = calendar(exception, master, other);
  assert.equal(updateEventSummary(raw, { uid: 'synthetic,id' }, 'new master'),
    raw.replace('SUMMARY:master', 'SUMMARY:new master'));
  assert.equal(updateEventSummary(raw, {
    uid: 'synthetic,id', recurrenceId: '20261102T090000',
  }, 'new exception'), raw.replace('SUMMARY:exception', 'SUMMARY:new exception'));
  for (const recurrenceId of ['20261102T090000Z', '2026-11-02T09:00:00', '']) {
    assert.throws(() => updateEventSummary(raw, { uid: 'synthetic,id', recurrenceId }, 'x'), /matching VEVENT/);
  }
});

test('event selection rejects missing/ambiguous events and never falls back to an alarm', () => {
  const alarmOnly = event('target', 'old').replace('SUMMARY:old\r\n', crlf([
    'BEGIN:VALARM', 'SUMMARY:alarm only', 'END:VALARM',
  ]));
  const cases = [
    [calendar(event('other')), { uid: 'missing' }, /matching VEVENT/],
    [calendar(event('target'), event('target')), { uid: 'target' }, /matching VEVENT/],
    [calendar(event('target', 'a', ['RECURRENCE-ID:20261102']),
      event('target', 'b', ['RECURRENCE-ID:20261102'])),
    { uid: 'target', recurrenceId: '20261102' }, /matching VEVENT/],
    [calendar(event('target', 'exception', ['RECURRENCE-ID:20261102'])),
    { uid: 'target' }, /matching VEVENT/],
    [calendar(alarmOnly), { uid: 'target' }, /exactly one SUMMARY/],
    [calendar(event('target', 'old', ['SUMMARY:duplicate'])),
    { uid: 'target' }, /exactly one SUMMARY/],
    [calendar(event('target', 'old', ['UID:target'])),
    { uid: 'target' }, /exactly one UID/],
    [calendar(event('target', 'old', ['RECURRENCE-ID:a', 'RECURRENCE-ID:b'])),
    { uid: 'target' }, /Duplicate RECURRENCE-ID/],
  ];
  for (const [raw, selector, pattern] of cases) {
    assert.throws(() => updateEventSummary(raw, selector, 'x'), pattern);
  }
});

test('vCard 3/4 editing preserves grouped FN header, N, multi-value properties and opaque data', () => {
  for (const version of ['3.0', '4.0']) {
    const raw = crlf([
      'BEGIN:VCARD', `VERSION:${version}`, 'UID:fictional-contact',
      'item1.fn;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":旧显', ' 示姓名',
      'N:Family;Given;Additional;Prefix;Suffix',
      'item1.EMAIL;TYPE=work,pref:one@example.invalid',
      'item2.EMAIL;TYPE=home:two@example.invalid',
      'ORG:Example\\;Company;Research;Team',
      'PHOTO;ENCODING=b;TYPE=JPEG:ZmFrZQ==', ' IHN5bnRoZXRpYw==',
      'X-UNKNOWN;LABEL="Colon: semicolon; quote":opaque', '\tdata',
      'REV:20000101T000000Z', 'END:VCARD',
    ]);
    assert.equal(updateContactName(raw, '新显示姓名'), raw.replace(
      'item1.fn;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":旧显\r\n 示姓名',
      'item1.fn;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":新显示姓名'));
  }
});

test('vCard rejects unsupported versions, multiple cards and missing or repeated FN', () => {
  for (const version of ['2.1', '5.0']) {
    assert.throws(() => updateContactName(card(version), 'x'), /3.0 and 4.0/);
  }
  assert.throws(() => updateContactName(card() + card(), 'x'), /exactly one VCARD/);
  assert.throws(() => updateContactName(card().replace('FN:old\r\n', ''), 'x'), /exactly one FN/);
  assert.throws(() => updateContactName(card('4.0', 'FN:first\r\nitem2.FN:second'), 'x'), /exactly one FN/);
  assert.throws(() => updateContactName(card().replace('VERSION:4.0', 'VERSION:4.0\r\nVERSION:3.0'), 'x'),
    /exactly one VERSION/);
});

test('new values escape backslash, punctuation and line injection and fold on UTF-8 byte boundaries', () => {
  const value = '虚构联系人🙂'.repeat(30) + '\\n;comma,\r\nEND:VCARD\nBEGIN:VEVENT\rtail\\;';
  const normalized = value.replace(/\r\n|\r/g, '\n');
  const contact = updateContactName(card('4.0', 'FN;LANGUAGE=zh:old'), value);
  const summary = updateEventSummary(calendar(event('target')), { uid: 'target' }, value);
  for (const [raw, prefix] of [[contact, 'FN;LANGUAGE=zh:'], [summary, 'SUMMARY:']]) {
    assertSafeFolding(raw);
    const logical = unfold(raw).split('\r\n').find(line => line.startsWith(prefix));
    assert.ok(logical);
    assert.equal(decode(logical.slice(prefix.length)), normalized);
    assert.ok(logical.includes('\\\\n\\;comma\\,\\nEND:VCARD\\nBEGIN:VEVENT\\ntail\\\\\\;'));
    assert.equal(raw.split('\r\n').filter(line => line === 'BEGIN:VEVENT').length,
      prefix === 'SUMMARY:' ? 1 : 0);
    assert.equal(raw.split('\r\n').filter(line => line === 'END:VCARD').length,
      prefix === 'SUMMARY:' ? 0 : 1);
  }
});

test('folded long parameter headers are preserved logically when replacing a target', () => {
  const prefix = `item1.FN;X-LABEL="${'合成'.repeat(25)}: label; value";LANGUAGE=zh`;
  const raw = card('4.0', prefix.replace('合成', '合\r\n 成') + ':old');
  const got = updateContactName(raw, '新姓名');
  assertSafeFolding(got);
  assert.ok(unfold(got).includes(`${prefix}:新姓名\r\n`));
});

test('LF input, blank lines and absent final newline remain intact outside the target', () => {
  const raw = card().replaceAll('\r\n', '\n').trimEnd().replace('\nN:', '\n\nN:');
  assert.equal(updateContactName(raw, '"quoted"'), raw.replace('FN:old', 'FN:"quoted"'));
  const empty = updateContactName(raw, '');
  assert.equal(empty, raw.replace('FN:old', 'FN:'));
});

test('legacy encodings and non-TEXT target values are rejected instead of converted', () => {
  for (const parameters of [
    ';ENCODING=QUOTED-PRINTABLE', ';ENCODING=b', ';CHARSET=ISO-8859-1',
    ';VALUE=uri', ';VALUE=TEXT;VALUE=uri',
  ]) {
    assert.throws(() => updateContactName(card('3.0', `FN${parameters}:old`), 'new'), /Unsupported/);
    const raw = calendar(event('target').replace('SUMMARY:', `SUMMARY${parameters}:`));
    assert.throws(() => updateEventSummary(raw, { uid: 'target' }, 'new'), /Unsupported/);
  }
  const raw = card('3.0', 'FN;CHARSET="UTF-8";VALUE=text:old');
  assert.equal(updateContactName(raw, 'new'), raw.replace(':old', ':new'));
});

test('malformed component boundaries and unsafe Unicode/control text fail explicitly', () => {
  for (const raw of [
    card().replace('END:VCARD', 'END:VEVENT'),
    card().replace('END:VCARD\r\n', ''),
    ' orphan\r\n' + card(),
    card().replace('FN:old', 'FN;LABEL="broken:old'),
  ]) assert.throws(() => updateContactName(raw, 'new'));
  for (const name of ['bad\u0000name', 'bad\u001bname', 'bad\ud800name']) {
    assert.throws(() => updateContactName(card(), name), /control character|Unicode/);
  }
});
