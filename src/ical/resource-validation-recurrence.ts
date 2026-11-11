import { properties } from '../content/index.js';
import type { Component, Property } from '../content/index.js';
import { parameter } from './properties.js';
import { hasUnsupportedEncoding, validateResourceDuration } from './resource-validation-properties.js';
import { CandidateBudget, parseRule } from './recurrence-rule.js';
import type { CalendarTime } from './time.js';
import { CalendarValidation, validationTime as timeFromProperty } from './resource-validation-context.js';

const ruleParts = new Set(['FREQ', 'UNTIL', 'COUNT', 'INTERVAL', 'BYSECOND', 'BYMINUTE',
  'BYHOUR', 'BYDAY', 'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYMONTH', 'BYSETPOS', 'WKST']);

export function validateResourceRule(property: Property, start: CalendarTime | undefined,
  context: CalendarValidation, observance = false): void {
  if (hasUnsupportedEncoding(property)) return;
  context.check('ICAL_RRULE_VALUE', '重复规则的语法、类型或关联约束不合法。', property.name, () => {
    context.type(property, 'RECUR');
    const parts = property.value.split(';');
    const seen = new Set<string>();
    for (const part of parts) {
      const [key, value, extra] = part.split('=');
      if (!key || !/^[a-z0-9-]+$/i.test(key) || !value || extra !== undefined || seen.has(key.toUpperCase())) throw new Error();
      seen.add(key.toUpperCase());
    }
    const known = parts.filter(part => ruleParts.has(part.split('=')[0]!.toUpperCase()));
    if (known.length !== parts.length) {
      context.issue('ICAL_RRULE_PART_UNSUPPORTED', '重复规则包含无法确认的扩展部分。', property.name, 'unsupported');
    }
    // 开始无法解释时仍检查规则语法，但不凭空认定原开始为 UTC。
    const until = known.find(part => /^UNTIL=/i.test(part))?.slice(6);
    const dateUntil = /^\d{8}$/.test(until ?? '');
    const nominal = dateUntil ? '20000101' :
      '20000101T000000' + (until !== undefined && !/Z$/i.test(until) ? '' : 'Z');
    const template = start ?? timeFromProperty({ ...property, value: nominal,
      parameters: new Map(dateUntil ? [['VALUE', ['DATE']]] : []),
    });
    const checked = known.map(part => {
      const [name, value] = part.toUpperCase().split('=');
      if ((name === 'COUNT' || name === 'INTERVAL') && value && /^\d+$/.test(value) &&
          /[1-9]/.test(value) && !Number.isSafeInteger(Number(value))) {
        context.issue('ICAL_RRULE_MAGNITUDE_UNSUPPORTED', '重复计数或间隔超出本机安全数值表示范围。', property.name, 'unsupported');
        // 只替代已确认合法的数值幅度，复用原解析器检查其余部分及 COUNT/UNTIL 互斥。
        return `${name}=1`;
      }
      if (/^UNTIL=.*T\d{4}60Z?$/i.test(part)) {
        context.issue('ICAL_LEAP_SECOND_UNSUPPORTED', '无法确认闰秒时间语义。', property.name, 'unsupported');
        return part.replace(/60(Z?)$/i, '59$1');
      }
      return part;
    });
    parseRule(checked.join(';'), observance ? { ...template, kind: 'zoned', tzid: 'UTC' } : template,
      'UTC', new CandidateBudget(Number.MAX_SAFE_INTEGER));
  });
}

function period(property: Property, raw: string, context: CalendarValidation): void {
  const parts = raw.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error();
  const parameters = new Map(property.parameters);
  parameters.set('VALUE', ['DATE-TIME']);
  const start = timeFromProperty({ ...property, parameters, value: parts[0] });
  if (/^[+-]?P/i.test(parts[1])) {
    validateResourceDuration({ ...property, value: parts[1], parameters: new Map([['VALUE', ['DURATION']]]) }, context);
  } else {
    const end = timeFromProperty({ ...property, parameters, value: parts[1] });
    if (end.kind !== start.kind || end.tzid !== start.tzid || end.value <= start.value) throw new Error();
  }
  context.issue('ICAL_RDATE_PERIOD_UNSUPPORTED', '无法完整确认期间型重复日期的语义。', property.name, 'unsupported');
}

export function validateResourceRecurrence(component: Component, context: CalendarValidation): void {
  const startProperty = properties(component, 'DTSTART')[0];
  let start: CalendarTime | undefined;
  if (startProperty && !hasUnsupportedEncoding(startProperty)) {
    try { start = timeFromProperty(startProperty); } catch { /* 单独时间检查已给出诊断。 */ }
  }
  if (!startProperty && ['RRULE', 'RDATE', 'EXDATE', 'EXRULE'].some(name => properties(component, name).length)) {
    context.issue('ICAL_RECURRENCE_START_REQUIRED', '重复集合需要开始时间。', 'DTSTART');
  }
  context.cardinality(component, 'RRULE');
  for (const property of properties(component, 'RRULE')) validateResourceRule(property, start, context);
  for (const property of properties(component, 'EXRULE')) {
    validateResourceRule(property, start, context);
    context.issue('ICAL_EXRULE_UNSUPPORTED', '无法确认旧排除规则语义。', 'EXRULE', 'unsupported');
  }
  for (const name of ['RDATE', 'EXDATE']) {
    for (const property of properties(component, name)) {
      if (hasUnsupportedEncoding(property)) continue;
      context.check('ICAL_RECURRENCE_DATE_VALUE', '重复日期值、类型或关联不合法。', name, () => {
        const type = parameter(property, 'VALUE')?.toUpperCase() ?? 'DATE-TIME';
        for (const value of property.value.split(',')) {
          if (type === 'PERIOD' && name === 'RDATE') { period(property, value, context); continue; }
          if (type !== 'DATE' && type !== 'DATE-TIME') throw new Error();
          const date = context.time({ ...property, value });
          if (date && start && ((date.kind === 'date') !== (start.kind === 'date'))) throw new Error();
        }
      });
    }
  }
  for (const recurrence of properties(component, 'RECURRENCE-ID')) {
    if (hasUnsupportedEncoding(recurrence)) continue;
    context.check('ICAL_RECURRENCE_ID_VALUE', '例外身份类型或关联不合法。', 'RECURRENCE-ID', () => {
      const value = timeFromProperty(recurrence);
      if (start && (value.kind === 'date') !== (start.kind === 'date')) throw new Error();
      const range = parameter(recurrence, 'RANGE');
      if (range !== undefined) {
        context.issue('ICAL_RANGE_UNSUPPORTED', '无法完整确认范围例外的语义。', 'RECURRENCE-ID', 'unsupported');
      }
    });
    if (['RRULE', 'RDATE', 'EXDATE', 'EXRULE'].some(name => properties(component, name).length)) {
      context.issue('ICAL_EXCEPTION_RECURRENCE_UNSUPPORTED', '无法确认例外组件自身重复集合的语义。', 'RECURRENCE-ID', 'unsupported');
    }
  }
}
