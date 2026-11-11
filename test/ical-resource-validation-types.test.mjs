import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCalendarResource } from '../dist/ical/index.js';

const secret = 'SYNTHETIC-PRIVATE-TYPE-71';
const join = lines => lines.join('\r\n');
const component = (kind, lines) => join([`BEGIN:${kind}`, ...lines, `END:${kind}`]);
const eventLines = ['UID:合成事件', 'DTSTAMP:20261110T000000Z', 'DTSTART:20261110T090000Z'];
const zoneLines = ['TZID:合成/时区'];
const onsetLines = ['DTSTART:19700101T000000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0100'];
const alarmLines = ['ACTION:DISPLAY', 'DESCRIPTION:合成提醒', 'TRIGGER:-PT5M'];
const propertyName = line => line.split(/[:;]/, 1)[0];
const replace = (lines, name, line) => [...lines.filter(value => propertyName(value) !== name), line];
const calendar = (children, root = ['VERSION:2.0', 'PRODID:合成类型测试']) => join([
  'BEGIN:VCALENDAR', ...root, ...children, 'END:VCALENDAR', '',
]);

/** 每个字段置于合法组件；不借用生产代码中的类型表形成测试预期。 */
function resource(name, line, place = 'event') {
  if (place === 'root') return calendar([component('VEVENT', eventLines)], replace(['VERSION:2.0', 'PRODID:合成类型测试'], name, line));
  if (place === 'zone') return calendar([component('VTIMEZONE', [...replace(zoneLines, name, line), component('STANDARD', onsetLines)])]);
  if (place === 'onset') return calendar([component('VTIMEZONE', [...zoneLines, component('STANDARD', replace(onsetLines, name, line))])]);
  if (place === 'alarm') {
    let fields = alarmLines;
    if (name === 'REPEAT') fields = [...fields, 'DURATION:PT1M'];
    if (name === 'DURATION') fields = [...fields, 'REPEAT:1'];
    return calendar([component('VEVENT', [...eventLines, component('VALARM', replace(fields, name, line))])]);
  }
  const kind = place === 'todo' ? 'VTODO' : 'VEVENT';
  let fields = place === 'todo' ? ['UID:合成待办', 'DTSTAMP:20261110T000000Z'] : eventLines;
  if (place === 'event' && ['DTEND', 'RECURRENCE-ID', 'RDATE', 'EXDATE'].includes(name) && /;VALUE=DATE(?:;|:)/.test(line)) {
    fields = replace(fields, 'DTSTART', 'DTSTART;VALUE=DATE:20261110');
  }
  return calendar([component(kind, replace(fields, name, line))]);
}

const fields = [
  ...['UID', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'COMMENT', 'CONTACT', 'CATEGORIES',
    'RESOURCES', 'STATUS', 'CLASS', 'TRANSP', 'RELATED-TO'].map(name => [name, ['TEXT'], 'event']),
  ...['VERSION', 'PRODID', 'CALSCALE', 'METHOD'].map(name => [name, ['TEXT'], 'root']),
  ['ACTION', ['TEXT'], 'alarm'], ['TZID', ['TEXT'], 'zone'], ['TZNAME', ['TEXT'], 'onset'],
  ...['DTSTART', 'DTEND', 'RECURRENCE-ID'].map(name => [name, ['DATE', 'DATE-TIME'], 'event']),
  ['DUE', ['DATE', 'DATE-TIME'], 'todo'],
  ...['DTSTAMP', 'CREATED', 'LAST-MODIFIED'].map(name => [name, ['DATE-TIME'], 'event']),
  ['COMPLETED', ['DATE-TIME'], 'todo'], ['DTSTART', ['DATE-TIME'], 'onset'],
  ['RRULE', ['RECUR'], 'event'], ['EXRULE', ['RECUR'], 'event'],
  ['RDATE', ['DATE', 'DATE-TIME', 'PERIOD'], 'event'], ['EXDATE', ['DATE', 'DATE-TIME'], 'event'],
  ['RDATE', ['DATE-TIME'], 'onset'], ['EXDATE', ['DATE-TIME'], 'onset'],
  ['DURATION', ['DURATION'], 'event'], ['DURATION', ['DURATION'], 'alarm'],
  ['SEQUENCE', ['INTEGER'], 'event'], ['PRIORITY', ['INTEGER'], 'event'],
  ['PERCENT-COMPLETE', ['INTEGER'], 'todo'], ['REPEAT', ['INTEGER'], 'alarm'],
  ['GEO', ['FLOAT'], 'event'], ['URL', ['URI'], 'event'], ['TZURL', ['URI'], 'zone'],
  ['ORGANIZER', ['CAL-ADDRESS'], 'event'], ['ATTENDEE', ['CAL-ADDRESS'], 'event'],
  ['TZOFFSETFROM', ['UTC-OFFSET'], 'onset'], ['TZOFFSETTO', ['UTC-OFFSET'], 'onset'],
  ['TRIGGER', ['DURATION', 'DATE-TIME'], 'alarm'], ['ATTACH', ['URI', 'BINARY'], 'event'],
];

for (const [name, types, place] of fields) {
  test(`声明类型独立检查：${place}/${name}`, () => {
    const wrongTypes = ['TEXT', 'INTEGER', 'DATE', 'DATE-TIME', 'RECUR', 'DURATION',
      'UTC-OFFSET', 'FLOAT', 'URI', 'CAL-ADDRESS', 'PERIOD', 'BINARY'].filter(type => !types.includes(type));
    for (const encoding of ['ENCODING=QUOTED-PRINTABLE', 'CHARSET=ISO-8859-1']) {
      for (const wrong of wrongTypes) {
        const result = validateCalendarResource(resource(name, `${name};${encoding};VALUE=${wrong}:${secret}`, place));
        assert.equal(result.valid, false);
        assert.ok(result.issues.some(issue => issue.code === 'ICAL_PROPERTY_VALUE_TYPE' && issue.property === name), JSON.stringify(result));
        assert.ok(result.issues.some(issue => issue.code === 'ICAL_ENCODING_UNSUPPORTED' && issue.property === name), JSON.stringify(result));
        assert.ok(!JSON.stringify(result).includes(secret));
      }
      for (const type of [undefined, ...types]) {
        const binaryEncoding = name === 'ATTACH' && type === 'BINARY' && encoding.startsWith('CHARSET') ? ';ENCODING=BASE64' : '';
        const line = `${name};${encoding}${binaryEncoding}${type === undefined ? '' : `;VALUE=${type}`}:${secret}`;
        const opaque = validateCalendarResource(resource(name, line, place));
        assert.equal(opaque.valid, false);
        assert.ok(opaque.issues.some(issue => issue.code === 'ICAL_ENCODING_UNSUPPORTED' && issue.property === name), JSON.stringify(opaque));
        assert.ok(opaque.issues.every(issue => issue.category === 'unsupported'), JSON.stringify(opaque));
      }
    }
  });
}

test('不透明字段不遮蔽元数据数量、位置、必需重复和兄弟修订诊断', () => {
  const raw = calendar([
    component('VEVENT', ['UID:合成甲', 'DTSTAMP:坏修订戳',
      `DTSTART;ENCODING=QUOTED-PRINTABLE;VALUE=INTEGER:${secret}`, 'SEQUENCE:坏序号']),
    component('VEVENT', ['UID:合成乙', 'DTSTAMP:20261110T000000Z',
      `SUMMARY;ENCODING=QUOTED-PRINTABLE;VALUE=TEXT;VALUE=INTEGER:${secret}`,
      `STATUS;ENCODING=QUOTED-PRINTABLE;RELATED=END:${secret}`]),
  ], ['VERSION:2.0', 'PRODID:合成甲', `PRODID;ENCODING=QUOTED-PRINTABLE;VALUE=INTEGER:${secret}`]);
  const result = validateCalendarResource(raw);
  for (const code of ['ICAL_ENCODING_UNSUPPORTED', 'ICAL_PROPERTY_PARAMETER', 'ICAL_DUPLICATE_PROPERTY',
    'ICAL_REQUIRED_PROPERTY', 'ICAL_TIME_VALUE', 'ICAL_INTEGER_VALUE']) {
    assert.ok(result.issues.some(issue => issue.code === code), JSON.stringify(result));
  }
  assert.ok(result.issues.some(issue => issue.category === 'invalid' && issue.property === 'DTSTART'));
  assert.ok(result.issues.some(issue => issue.property === 'SEQUENCE' && JSON.stringify(issue.componentPath) === '[0]'));
  assert.ok(!JSON.stringify(result).includes(secret));
});

test('已支持的参数数量和关联位置不依赖旧编码内容', () => {
  for (const [name, line, place] of [
    ['DTSTART', `DTSTART;ENCODING=QUOTED-PRINTABLE;TZID=UTC,UTC:${secret}`, 'event'],
    ['DTSTART', `DTSTART;ENCODING=QUOTED-PRINTABLE;VALUE=DATE;TZID=UTC:${secret}`, 'event'],
    ['RECURRENCE-ID', `RECURRENCE-ID;ENCODING=QUOTED-PRINTABLE;RANGE=THISANDFUTURE,THISANDFUTURE:${secret}`, 'event'],
    ['TRIGGER', `TRIGGER;ENCODING=QUOTED-PRINTABLE;RELATED=START,END:${secret}`, 'alarm'],
    ['TRIGGER', `TRIGGER;ENCODING=QUOTED-PRINTABLE;VALUE=DATE-TIME;RELATED=END:${secret}`, 'alarm'],
    ['ATTACH', `ATTACH;ENCODING=BASE64,BASE64;VALUE=BINARY:${secret}`, 'event'],
  ]) {
    const result = validateCalendarResource(resource(name, line, place));
    assert.ok(result.issues.some(issue => issue.code === 'ICAL_PROPERTY_PARAMETER' && issue.property === name), JSON.stringify(result));
    assert.ok(result.issues.some(issue => issue.code === 'ICAL_ENCODING_UNSUPPORTED' && issue.property === name), JSON.stringify(result));
  }
});

test('已有未编码值错误码及扩展属性边界保持', () => {
  for (const [name, line, code, place] of [
    ['STATUS', 'STATUS:错误状态', 'ICAL_STATUS', 'event'],
    ['DTSTART', 'DTSTART:错误日期', 'ICAL_TIME_VALUE', 'event'],
    ['EXDATE', 'EXDATE;VALUE=PERIOD:20261110T090000Z/PT1H', 'ICAL_RECURRENCE_DATE_VALUE', 'event'],
    ['TZOFFSETFROM', 'TZOFFSETFROM:错误偏移', 'ICAL_TIMEZONE_OFFSET', 'onset'],
  ]) {
    assert.ok(validateCalendarResource(resource(name, line, place)).issues.some(issue => issue.code === code));
  }
  for (const type of ['INTEGER', 'X-CUSTOM']) {
    const result = validateCalendarResource(resource('X-SYNTHETIC', `X-SYNTHETIC;ENCODING=QUOTED-PRINTABLE;VALUE=${type}:${secret}`));
    assert.ok(result.issues.every(issue => issue.category === 'unsupported'), JSON.stringify(result));
  }
  assert.equal(validateCalendarResource(resource('X-SYNTHETIC', 'X-SYNTHETIC;X-PARAM=保留:合成扩展')).valid, true);
});
