import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCalendarResource } from '../dist/ical/index.js';
const calendar = (...parts) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:合成测试', ...parts, 'END:VCALENDAR', ''].join('\r\n');
const event = (...parts) => ['BEGIN:VEVENT', 'UID:合成事件', 'DTSTAMP:20261110T000000Z',
  'DTSTART:20261110T090000Z', ...parts, 'END:VEVENT'].join('\r\n');
const alarm = (...parts) => ['BEGIN:VALARM', ...parts, 'END:VALARM'].join('\r\n');
const zone = (...parts) => ['BEGIN:VTIMEZONE', 'TZID:合成/时区', ...parts, 'END:VTIMEZONE'].join('\r\n');
const standard = (...parts) => ['BEGIN:STANDARD', ...parts, 'END:STANDARD'].join('\r\n');
const issue = (raw, expected, category = 'invalid') => {
  const result = validateCalendarResource(raw);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(item => item.code === expected && item.category === category), JSON.stringify(result));
  return result;
};

test('所有既有提醒的必需字段、触发格式及父时间依赖均检查', () => {
  assert.deepEqual(validateCalendarResource(calendar(event(alarm('ACTION:DISPLAY', 'DESCRIPTION:合成提醒', 'TRIGGER:-PT5M')))),
    { valid: true, issues: [] });
  const raw = calendar(event(alarm('ACTION:DISPLAY', 'TRIGGER:-PT5M'),
    alarm('ACTION:DISPLAY', 'DESCRIPTION:合成提醒', 'TRIGGER;RELATED=END:-PT5M')));
  const result = issue(raw, 'ICAL_REQUIRED_PROPERTY');
  assert.ok(result.issues.some(i => i.code === 'ICAL_ALARM_TIME_DEPENDENCY' && JSON.stringify(i.componentPath) === '[0,1]'));
  for (const trigger of ['TRIGGER:错误', 'TRIGGER;VALUE=DATE-TIME:20261110T080000',
    'TRIGGER;VALUE=DATE-TIME;RELATED=END:20261110T080000Z', 'TRIGGER;RELATED=错误:-PT5M']) {
    issue(calendar(event(alarm('ACTION:DISPLAY', 'DESCRIPTION:提醒', trigger))), 'ICAL_ALARM_VALUE');
  }
  const todo = ['BEGIN:VTODO', 'UID:合成待办', 'DTSTAMP:20261110T000000Z',
    alarm('ACTION:DISPLAY', 'DESCRIPTION:提醒', 'TRIGGER:-PT5M'), 'END:VTODO'].join('\r\n');
  issue(calendar(todo), 'ICAL_ALARM_TIME_DEPENDENCY');
  for (const end of ['DTEND:20261110T100000Z', 'DURATION:PT1H']) {
    assert.equal(validateCalendarResource(calendar(event(end,
      alarm('ACTION:DISPLAY', 'DESCRIPTION:提醒', 'TRIGGER;RELATED=END:-PT5M')))).valid, true);
  }
});

test('邮件和声音提醒按动作检查属性，重复提醒要求成对时长与次数', () => {
  for (const parts of [
    ['ACTION:EMAIL', 'TRIGGER:-PT5M', 'DESCRIPTION:内容'],
    ['ACTION:DISPLAY', 'TRIGGER:-PT5M', 'DESCRIPTION:内容', 'REPEAT:2'],
    ['ACTION:DISPLAY', 'TRIGGER:-PT5M', 'DESCRIPTION:内容', 'REPEAT:-1', 'DURATION:PT1M'],
    ['ACTION:AUDIO', 'TRIGGER:-PT5M', 'ATTACH:https://example.invalid/a', 'ATTACH:https://example.invalid/b'],
  ]) assert.equal(validateCalendarResource(calendar(event(alarm(...parts)))).valid, false);
  for (const parts of [
    ['ACTION:EMAIL', 'TRIGGER:-PT5M', 'DESCRIPTION:内容', 'SUMMARY:主题', 'ATTENDEE:mailto:synthetic@example.invalid'],
    ['ACTION:AUDIO', 'TRIGGER;VALUE=DATE-TIME:20261110T080000Z', 'ATTACH:https://example.invalid/audio'],
    ['ACTION:DISPLAY', 'TRIGGER:-PT5M', 'DESCRIPTION:内容', 'REPEAT:2', 'DURATION:PT1M'],
  ]) assert.equal(validateCalendarResource(calendar(event(alarm(...parts)))).valid, true);
});

test('错误或不足的所有时区与转换子件明确给出非法诊断', () => {
  issue(calendar(event(), zone()), 'ICAL_TIMEZONE_OBSERVANCE_REQUIRED');
  const broken = zone(standard('DTSTART;VALUE=DATE:20261101', 'TZOFFSETFROM:+2500', 'TZOFFSETTO:-0000'),
    ['BEGIN:DAYLIGHT', 'DTSTART:20260301T020000', 'TZOFFSETFROM:+0100', 'END:DAYLIGHT'].join('\r\n'));
  const result = issue(calendar(event(), broken), 'ICAL_TIMEZONE_START');
  assert.ok(result.issues.some(i => i.code === 'ICAL_TIMEZONE_OFFSET' && JSON.stringify(i.componentPath) === '[1,0]'));
  assert.ok(result.issues.some(i => i.code === 'ICAL_REQUIRED_PROPERTY' && i.property === 'TZOFFSETTO' &&
    JSON.stringify(i.componentPath) === '[1,1]'));
  issue(calendar(zone(standard('DTSTART:20261101T020000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
    'RRULE:FREQ=错误'))), 'ICAL_RRULE_VALUE');
  issue(calendar(zone(standard('DTSTART:20261101T020000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
    'RDATE:20261102T020000Z'))), 'ICAL_TIMEZONE_RDATE');
  issue(calendar(zone(), zone()), 'ICAL_TIMEZONE_ID');
});

test('合法但无法完整确认的自定义时区不伪称非法或完整支持', () => {
  const raw = calendar(zone(standard('DTSTART:20261101T020000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU;UNTIL=20301101T000000Z')),
    event().replace('DTSTART:20261110T090000Z', 'DTSTART;TZID=合成/时区:20261110T090000'));
  const result = issue(raw, 'ICAL_TIMEZONE_UNRESOLVED', 'unsupported');
  assert.equal(result.issues.some(i => i.category === 'invalid'), false, JSON.stringify(result));
  assert.ok(result.issues.some(i => i.code === 'ICAL_TIMEZONE_UNRESOLVED'));
});

test('未知合法属性和参数可保留，范围、期间及未知动作明确标记能力边界', () => {
  assert.equal(validateCalendarResource(calendar(event('X-SECRET;X-OPTION=保留:合成值',
    'SUMMARY;LANGUAGE=zh;X-OPTION=保留:合成标题', 'IANA-EXTENSION:合成值'))).valid, true);
  const examples = [
    ['RECURRENCE-ID;RANGE=THISANDFUTURE:20261110T090000Z', 'ICAL_RANGE_UNSUPPORTED'],
    ['RDATE;VALUE=PERIOD:20261111T090000Z/PT1H', 'ICAL_RDATE_PERIOD_UNSUPPORTED'],
    [alarm('ACTION:X-APP', 'TRIGGER:-PT5M'), 'ICAL_ALARM_ACTION_UNSUPPORTED'],
    ['RRULE:FREQ=DAILY;X-PART=合成值', 'ICAL_RRULE_PART_UNSUPPORTED'],
    ['SUMMARY;ENCODING=QUOTED-PRINTABLE:=E4=BE=8B', 'ICAL_ENCODING_UNSUPPORTED'],
  ];
  for (const [content, expected] of examples) {
    const result = issue(calendar(event(content)), expected, 'unsupported');
    assert.equal(result.issues.some(i => i.category === 'invalid'), false, JSON.stringify(result));
  }
  issue(calendar(event('RDATE;VALUE=PERIOD:20261111T090000Z/错误')), 'ICAL_RECURRENCE_DATE_VALUE');
  const result = issue(calendar(event('RRULE:FREQ=错误;X-PART=合成值')), 'ICAL_RRULE_VALUE');
  assert.ok(result.issues.some(i => i.category === 'unsupported'));
});

test('提醒和时区的错位字段及多个独立问题不会被首个触发错误遮蔽', () => {
  const raw = calendar(event(alarm('ACTION:DISPLAY', 'TRIGGER:错误', 'DURATION:-PT1M', 'REPEAT:-1',
    'SEQUENCE:错误'), alarm('ACTION:AUDIO', 'TRIGGER:-PT5M', 'DESCRIPTION:不适用的属性')),
    zone(standard('DTSTART:20261101T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'SEQUENCE:2')));
  const result = issue(raw, 'ICAL_ALARM_VALUE');
  for (const expected of ['ICAL_DURATION_VALUE', 'ICAL_INTEGER_VALUE', 'ICAL_REQUIRED_PROPERTY',
    'ICAL_PROPERTY_PLACEMENT', 'ICAL_ALARM_ACTION_PROPERTY']) {
    assert.ok(result.issues.some(item => item.code === expected), expected);
  }
  const leap = validateCalendarResource(calendar(event(alarm('ACTION:AUDIO', 'TRIGGER;VALUE=DATE-TIME:20161231T235960Z'))));
  assert.equal(leap.valid, false);
  assert.ok(leap.issues.every(item => item.category === 'unsupported'), JSON.stringify(leap));
});

test('已知组件错位及嵌套不能绕过，未知扩展组件不是当然非法', () => {
  issue(calendar(event(event())), 'ICAL_COMPONENT_PLACEMENT');
  issue(calendar(event(alarm('ACTION:DISPLAY', 'DESCRIPTION:提醒', 'TRIGGER:-PT5M',
    event()))), 'ICAL_COMPONENT_PLACEMENT');
  const result = issue(calendar('BEGIN:X-COMPONENT\r\nX-VALUE:合成值\r\nEND:X-COMPONENT'),
    'ICAL_COMPONENT_UNSUPPORTED', 'unsupported');
  assert.equal(result.issues.some(i => i.category === 'invalid'), false);
});
