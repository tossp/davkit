import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCalendarResource, parseCalendarDuration, expandEvents } from '../dist/ical/index.js';

const calendar = (...parts) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:合成审阅', ...parts, 'END:VCALENDAR', ''].join('\r\n');
const event = (...parts) => ['BEGIN:VEVENT', 'UID:合成事件', 'DTSTAMP:20261110T000000Z',
  'DTSTART:20261110T090000Z', ...parts, 'END:VEVENT'].join('\r\n');
const standard = (...parts) => ['BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0100', ...parts, 'END:STANDARD'].join('\r\n');
const zone = (...parts) => ['BEGIN:VTIMEZONE', 'TZID:合成/时区', ...parts, 'END:VTIMEZONE'].join('\r\n');
const alarm = (...parts) => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:合成提醒', ...parts, 'END:VALARM'].join('\r\n');
const onlyUnsupported = raw => {
  const result = validateCalendarResource(raw);
  assert.equal(result.valid, false, JSON.stringify(result));
  assert.ok(result.issues.some(issue => issue.category === 'unsupported'), JSON.stringify(result));
  assert.ok(result.issues.every(issue => issue.category === 'unsupported'), JSON.stringify(result));
  return result;
};
const invalid = (raw, code) => {
  const result = validateCalendarResource(raw);
  assert.ok(result.issues.some(issue => issue.category === 'invalid' && (!code || issue.code === code)), JSON.stringify(result));
};
const huge = '9007199254740992';

test('审阅一：合法未引用时区及仅时区资源通过，未知时钟引用仍定位到属性', () => {
  for (const raw of [calendar(zone(standard())), calendar(zone(standard()), event())]) {
    assert.deepEqual(validateCalendarResource(raw), { valid: true, issues: [] });
  }
  const result = onlyUnsupported(calendar(zone(standard()), event().replace(
    'DTSTART:20261110T090000Z', 'DTSTART;TZID=合成/时区:20261110T090000')));
  assert.ok(result.issues.every(issue => issue.code === 'ICAL_TIMEZONE_UNRESOLVED' && issue.property === 'DTSTART'));
  invalid(calendar(zone()), 'ICAL_TIMEZONE_OBSERVANCE_REQUIRED');
  invalid(calendar(zone(standard().replace('TZOFFSETTO:+0100\r\n', ''))), 'ICAL_REQUIRED_PROPERTY');
});

test('审阅二：转换子件合法 EXDATE 通过，非本地日期时间及旧编码分别诊断', () => {
  assert.deepEqual(validateCalendarResource(calendar(zone(standard('EXDATE:19700102T000000,19700103T000000')))),
    { valid: true, issues: [] });
  for (const line of ['EXDATE:19700102T000000Z', 'EXDATE;TZID=UTC:19700102T000000',
    'EXDATE;VALUE=DATE:19700102', 'EXDATE:19700230T000000']) {
    invalid(calendar(zone(standard(line))));
  }
  onlyUnsupported(calendar(zone(standard('EXDATE;ENCODING=QUOTED-PRINTABLE:合成不透明值'))));
  assert.equal(validateCalendarResource(calendar(event('EXDATE:20261111T090000Z'))).valid, true);
});

test('审阅三：闰秒终点不借归一化制造顺序错误，日期类型错误仍拒绝', () => {
  const raw = calendar(event('DTEND:20161231T235960Z').replace('DTSTART:20261110T090000Z', 'DTSTART:20161231T235959Z'));
  onlyUnsupported(raw);
  onlyUnsupported(raw.replaceAll('VEVENT', 'VTODO').replace('DTEND:', 'DUE:'));
  invalid(raw.replace('DTEND:20161231T235960Z', 'DTEND:20161231T235959Z'), 'ICAL_TIME_ORDER');
  invalid(raw.replace('DTSTART:20161231T235959Z', 'DTSTART;VALUE=DATE:20161231'), 'ICAL_TIME_ORDER');
});

test('审阅四：不支持编码不进入文本语义分支，独立结构错误仍保留', () => {
  const examples = [
    calendar(event()).replace('PRODID:合成审阅', 'PRODID;ENCODING=QUOTED-PRINTABLE:不透明产品'),
    calendar(zone(standard())).replace('TZID:合成/时区', 'TZID;ENCODING=QUOTED-PRINTABLE:不透明时区'),
    calendar(event('STATUS;ENCODING=QUOTED-PRINTABLE:不透明状态', 'TRANSP;CHARSET=旧字符集:不透明透明度')),
    calendar(event('RRULE:FREQ=DAILY;UNTIL=20261113T090000').replace(
      'DTSTART:20261110T090000Z', 'DTSTART;ENCODING=QUOTED-PRINTABLE:不透明开始')),
    calendar(zone(standard().replace('DTSTART:19700101T000000', 'DTSTART;ENCODING=QUOTED-PRINTABLE:不透明时间'))),
    calendar(zone(standard().replace('TZOFFSETFROM:+0100', 'TZOFFSETFROM;ENCODING=QUOTED-PRINTABLE:不透明偏移'))),
    calendar(event(alarm('TRIGGER:-PT5M', 'ATTACH:https://example.invalid/a')).replace(
      'ACTION:DISPLAY', 'ACTION;ENCODING=QUOTED-PRINTABLE:DISPLAY')),
  ];
  for (const raw of examples) onlyUnsupported(raw);
  invalid(examples[0].replace('PRODID;ENCODING', 'PRODID:另一个\r\nPRODID;ENCODING'), 'ICAL_DUPLICATE_PROPERTY');
  invalid(examples[1].replace('TZOFFSETTO:+0100\r\n', ''), 'ICAL_REQUIRED_PROPERTY');
  invalid(calendar(event()).replace('PRODID:合成审阅', 'PRODID:'), 'ICAL_PRODID');
  invalid(calendar(zone(standard()), zone(standard())), 'ICAL_TIMEZONE_ID');
  invalid(calendar(zone(standard())).replace('TZID:合成/时区', 'TZID:'), 'ICAL_TIMEZONE_ID');
});

test('审阅五：语法合法的超大计数、间隔、时长明确为能力边界', () => {
  for (const part of [`COUNT=${huge}`, `INTERVAL=${huge}`]) onlyUnsupported(calendar(event(`RRULE:FREQ=DAILY;${part}`)));
  for (const duration of [`P${huge}D`, `P${huge}W`, `PT${huge}H`, `PT${huge}M`, `PT${huge}S`]) {
    onlyUnsupported(calendar(event(`DURATION:${duration}`)));
  }
  onlyUnsupported(calendar(event(`DURATION:P${huge}D`).replace('DTSTART:20261110T090000Z', 'DTSTART;VALUE=DATE:20261110')));
  onlyUnsupported(calendar(event(alarm(`TRIGGER:-P${huge}D`))));
  onlyUnsupported(calendar(event(alarm('TRIGGER:-PT5M', 'REPEAT:1', `DURATION:P${huge}D`))));
  onlyUnsupported(calendar(event(`RDATE;VALUE=PERIOD:20261111T090000Z/P${huge}D`)));
});

test('审阅五：超大合法值不遮蔽互斥、符号、零值和其他规则错误', () => {
  for (const part of ['COUNT=0', 'COUNT=-1', 'COUNT=错误', 'INTERVAL=0', 'INTERVAL=-1']) {
    invalid(calendar(event(`RRULE:FREQ=DAILY;${part}`)), 'ICAL_RRULE_VALUE');
  }
  for (const duration of ['P0D', 'PT0S', `-P${huge}D`, `P${huge}X`, 'P错误D']) {
    invalid(calendar(event(`DURATION:${duration}`)), 'ICAL_DURATION_VALUE');
  }
  invalid(calendar(event(`RRULE:FREQ=DAILY;COUNT=${huge};UNTIL=20261111T090000Z`)), 'ICAL_RRULE_VALUE');
  invalid(calendar(event(`RRULE:FREQ=错误;INTERVAL=${huge}`)), 'ICAL_RRULE_VALUE');
  invalid(calendar(event(`DURATION:PT${huge}S`).replace('DTSTART:20261110T090000Z', 'DTSTART;VALUE=DATE:20261110')),
    'ICAL_DURATION_START_TYPE');
  invalid(calendar(event(`DURATION:P${huge}D`, 'DTEND:20261110T100000Z')), 'ICAL_END_DURATION_CONFLICT');
  assert.throws(() => parseCalendarDuration(`P${huge}D`));
  assert.throws(() => expandEvents(calendar(event(`RRULE:FREQ=DAILY;COUNT=${huge}`)), {
    start: '20261101T000000Z', end: '20261201T000000Z', timeZone: 'UTC',
  }));
});
