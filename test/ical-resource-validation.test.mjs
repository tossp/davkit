import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCalendarResource, parseCalendar, updateCalendarComponent } from '../dist/ical/index.js';

const stamp = 'DTSTAMP:20261110T080000Z';
const event = (lines = [], uid = '合成身份', kind = 'VEVENT') => [
  `BEGIN:${kind}`, `UID:${uid}`, stamp,
  ...(kind === 'VEVENT' ? ['DTSTART:20261110T090000Z'] : []), ...lines, `END:${kind}`,
].join('\r\n');
const calendar = (...children) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//合成测试//ZH',
  ...children, 'END:VCALENDAR', ''].join('\r\n');
const code = (result, expected, property) => assert.ok(result.issues.some(issue => issue.code === expected &&
  (property === undefined || issue.property === property)), JSON.stringify(result));

test('四类兼容源仍可读取原文，独立校验拒绝真实错误', () => {
  const examples = [
    calendar(event(['DTEND:20261110T100000Z', 'DURATION:PT1H'])),
    calendar(event(['RRULE:FREQ=DAILY;COUNT=3;UNTIL=20261113T090000Z'])),
    calendar(event(['RRULE:FREQ=DAILY;UNTIL=20261113T090000Z']).replace(
      'DTSTART:20261110T090000Z', 'DTSTART;VALUE=DATE:20261110')),
    calendar(event(['RRULE:FREQ=错误频率'])),
  ];
  for (const raw of examples) {
    assert.equal(parseCalendar(raw).raw, raw);
    assert.equal(updateCalendarComponent(raw, { kind: 'VEVENT', uid: '合成身份' }, {}), raw);
    assert.equal(validateCalendarResource(raw).valid, false);
  }
  code(validateCalendarResource(examples[0]), 'ICAL_END_DURATION_CONFLICT');
  for (const raw of examples.slice(1)) code(validateCalendarResource(raw), 'ICAL_RRULE_VALUE');
});

test('合法事件、待办、日记与有限或无限重复无需查询窗口即可检查', () => {
  const examples = [
    calendar(event()),
    calendar(event(['DTEND:20261110T100000Z', 'SEQUENCE:2', 'LAST-MODIFIED:20261110T080000Z'])),
    calendar(event(['DURATION:P1D', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=2TU'])),
    calendar(event(['RRULE:FREQ=DAILY;COUNT=3', 'RDATE:20261115T090000Z,20261116T090000Z', 'EXDATE:20261111T090000Z'])),
    calendar(event(['DTSTART;VALUE=DATE:20261110', 'DUE;VALUE=DATE:20261111'], '待办', 'VTODO')),
    calendar(event(['DTSTART;VALUE=DATE:20261110', 'DESCRIPTION:第一条', 'DESCRIPTION:第二条'], '日记', 'VJOURNAL')),
    calendar(event(['RRULE:FREQ=DAILY;UNTIL=20261113']).replace(
      'DTSTART:20261110T090000Z', 'DTSTART;VALUE=DATE:20261110')),
  ];
  for (const raw of examples) assert.deepEqual(validateCalendarResource(raw), { valid: true, issues: [] });
});

test('根字段、根结构及所有兄弟组件均纳入检查', () => {
  const raw = calendar(event(), event(['LAST-MODIFIED:非法', 'SEQUENCE:-1'], '兄弟')).replace(
    'VERSION:2.0', 'VERSION:3.0\r\nVERSION:2.0').replace('PRODID:-//合成测试//ZH\r\n', '');
  const result = validateCalendarResource(raw);
  code(result, 'ICAL_VERSION', 'VERSION');
  code(result, 'ICAL_DUPLICATE_PROPERTY', 'VERSION');
  code(result, 'ICAL_REQUIRED_PROPERTY', 'PRODID');
  code(result, 'ICAL_TIME_VALUE', 'LAST-MODIFIED');
  code(result, 'ICAL_INTEGER_VALUE', 'SEQUENCE');
  assert.ok(result.issues.some(issue => issue.property === 'SEQUENCE' && JSON.stringify(issue.componentPath) === '[1]'));
  for (const source of ['', calendar().replace('END:VCALENDAR', 'END:VEVENT'), calendar()]) {
    assert.equal(validateCalendarResource(source).valid, false);
  }
});

test('坏重复规则不遮蔽所有独立受管字段错误或重复项', () => {
  const raw = calendar(event(['RRULE:FREQ=错误', 'LAST-MODIFIED:秘密错误', 'SEQUENCE:秘密错误',
    'DTSTAMP:20261110T090000', 'CREATED;VALUE=DATE:20261110']));
  const result = validateCalendarResource(raw);
  code(result, 'ICAL_RRULE_VALUE');
  code(result, 'ICAL_TIME_VALUE', 'LAST-MODIFIED');
  code(result, 'ICAL_INTEGER_VALUE', 'SEQUENCE');
  code(result, 'ICAL_UTC_REQUIRED', 'DTSTAMP');
  code(result, 'ICAL_DUPLICATE_PROPERTY', 'DTSTAMP');
  code(result, 'ICAL_UTC_REQUIRED', 'CREATED');
});

test('全部主件与例外检查身份去重及日期关联', () => {
  const detached = event(['RECURRENCE-ID:20261111T090000Z']);
  assert.equal(validateCalendarResource(calendar(event(['RRULE:FREQ=DAILY']), detached)).valid, true);
  code(validateCalendarResource(calendar(event(), event())), 'ICAL_COMPONENT_IDENTITY');
  code(validateCalendarResource(calendar(event(), detached, detached)), 'ICAL_COMPONENT_IDENTITY');
  code(validateCalendarResource(calendar(event(), event(['RECURRENCE-ID;VALUE=DATE:20261111']))), 'ICAL_RECURRENCE_ID_VALUE');
  const dateMaster = event().replace('DTSTART:20261110T090000Z', 'DTSTART;VALUE=DATE:20261110');
  code(validateCalendarResource(calendar(detached, dateMaster)), 'ICAL_EXCEPTION_MASTER_TYPE');
});

test('所有受支持字段的显式类型和跨字段约束不能被文本类型绕过', () => {
  const cases = [
    ['DTEND:20261110T080000Z', 'ICAL_TIME_ORDER'],
    ['SEQUENCE;VALUE=TEXT:1', 'ICAL_INTEGER_VALUE'],
    ['LAST-MODIFIED;VALUE=TEXT:秘密', 'ICAL_TIME_VALUE'],
    ['DURATION:PT0S', 'ICAL_DURATION_VALUE'],
    ['RRULE;VALUE=TEXT:FREQ=DAILY', 'ICAL_RRULE_VALUE'],
    ['RDATE;VALUE=DATE:20260230', 'ICAL_TIME_VALUE'],
    ['EXDATE;VALUE=DATE:20261110', 'ICAL_RECURRENCE_DATE_VALUE'],
    ['PRIORITY:10', 'ICAL_INTEGER_VALUE'],
    ['STATUS:错误', 'ICAL_STATUS'],
    ['GEO:100;0', 'ICAL_GEO_VALUE'],
    ['URL:不是地址', 'ICAL_URI_VALUE'],
  ];
  for (const [line, expected] of cases) code(validateCalendarResource(calendar(event([line]))), expected);
  code(validateCalendarResource(calendar(event(['DURATION:PT1H']).replace(
    'DTSTART:20261110T090000Z', 'DTSTART;VALUE=DATE:20261110'))), 'ICAL_DURATION_START_TYPE');
  code(validateCalendarResource(calendar(event(['DUE:20261110T100000Z'], '待办', 'VTODO')
    .replace('DUE:20261110T100000Z', 'DUE:20261110T100000Z\r\nDURATION:PT1H'))), 'ICAL_END_DURATION_CONFLICT');
});

test('合法日历元数据扩展和二进制附件保留，错误参数与错位字段仍拒绝', () => {
  const raw = calendar(event(['ATTACH;ENCODING=BASE64;VALUE=BINARY:YWJj'])).replace('VERSION:2.0',
    'VERSION;VALUE=TEXT:2.0\r\nUID:日历独立身份\r\nLAST-MODIFIED:20261110T000000Z\r\nURL:https://example.invalid/calendar');
  assert.deepEqual(validateCalendarResource(raw), { valid: true, issues: [] });
  code(validateCalendarResource(calendar(event(['SEQUENCE;TZID=UTC:1']))), 'ICAL_PROPERTY_PARAMETER');
  code(validateCalendarResource(calendar(event(['SUMMARY;RANGE=THISANDFUTURE:标题']))), 'ICAL_PROPERTY_PARAMETER');
  code(validateCalendarResource(calendar(event()).replace('VERSION:2.0', 'VERSION:2.0\r\nACTION:DISPLAY')), 'ICAL_PROPERTY_PLACEMENT');
  code(validateCalendarResource(calendar(event(), event([], '合成身份', 'VTODO'))), 'ICAL_COMPONENT_IDENTITY');
});

test('闰秒和未解析的时钟只报告能力边界，不被误判为非法', () => {
  const examples = [
    calendar(event(['DURATION:PT1M']).replace('DTSTART:20261110T090000Z', 'DTSTART:20161231T235960Z')),
    calendar(event(['RRULE:FREQ=DAILY;UNTIL=20161231T235960Z'])),
    calendar(event(['RECURRENCE-ID:20161231T235960Z'])),
    calendar(event(['DTEND;TZID=自定义/时区:20261110T080000']).replace(
      'DTSTART:20261110T090000Z', 'DTSTART;TZID=自定义/时区:20261110T090000')),
  ];
  for (const raw of examples) {
    const result = validateCalendarResource(raw);
    assert.equal(result.valid, false);
    assert.ok(result.issues.every(issue => issue.category === 'unsupported'), JSON.stringify(result));
  }
  const encoded = validateCalendarResource(calendar(event().replace('UID:合成身份', 'UID;ENCODING=QUOTED-PRINTABLE:=E4=BE=8B')));
  assert.equal(encoded.valid, false);
  assert.ok(encoded.issues.every(issue => issue.category === 'unsupported'), JSON.stringify(encoded));
});

test('诊断固定脱敏、可序列化；源文本和旧读取行为不变且校验不联网', () => {
  const secret = 'SYNTHETIC-PRIVATE-VALUE-53';
  const raw = calendar(event([`RRULE:FREQ=${secret}`, `LAST-MODIFIED:${secret}`, `SEQUENCE:${secret}`], secret));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('不允许网络'); };
  try {
    const before = raw;
    const result = validateCalendarResource(raw);
    assert.equal(raw, before);
    assert.equal(parseCalendar(raw).raw, before);
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.ok(result.issues.length >= 3);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
    for (const issue of result.issues) {
      assert.ok(['invalid', 'unsupported'].includes(issue.category));
      assert.ok(Array.isArray(issue.componentPath));
      assert.ok(!('raw' in issue) && !('cause' in issue) && !('uid' in issue));
    }
  } finally { globalThis.fetch = originalFetch; }
});
