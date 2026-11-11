import { properties } from '../content/index.js';
import type { Component } from '../content/index.js';
import { validateAlarmTrigger } from './alarms.js';
import { parameter, scalarText } from './properties.js';
import { CalendarValidation, validationTime as timeFromProperty, validationTimeProperty } from './resource-validation-context.js';
import { hasUnsupportedEncoding, validateResourceDuration } from './resource-validation-properties.js';
import { validateResourceRule } from './resource-validation-recurrence.js';

const controlled = new Set(['VERSION', 'PRODID', 'CALSCALE', 'METHOD', 'UID', 'RECURRENCE-ID',
  'DTSTART', 'DTEND', 'DUE', 'DURATION', 'DTSTAMP', 'LAST-MODIFIED', 'CREATED', 'COMPLETED',
  'SEQUENCE', 'PRIORITY', 'PERCENT-COMPLETE', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'STATUS',
  'CLASS', 'TRANSP', 'GEO', 'URL', 'ORGANIZER', 'ATTENDEE', 'ATTACH', 'CATEGORIES', 'RESOURCES',
  'COMMENT', 'CONTACT', 'RELATED-TO', 'RRULE', 'RDATE', 'EXDATE', 'EXRULE', 'FREEBUSY',
  'ACTION', 'TRIGGER', 'REPEAT', 'TZID', 'TZURL', 'TZNAME', 'TZOFFSETFROM', 'TZOFFSETTO']);

function childProperties(component: Component, allowed: readonly string[], context: CalendarValidation): void {
  for (const property of component.properties) {
    if (controlled.has(property.name) && !allowed.includes(property.name)) {
      context.issue('ICAL_PROPERTY_PLACEMENT', '属性位于不允许的组件。', property.name);
    }
  }
}

export function validateResourceAlarm(component: Component, parent: Component, context: CalendarValidation): void {
  childProperties(component, ['ACTION', 'TRIGGER', 'DURATION', 'REPEAT', 'DESCRIPTION', 'SUMMARY',
    'ATTENDEE', 'ATTACH', 'UID'], context);
  const action = context.cardinality(component, 'ACTION', true);
  context.cardinality(component, 'TRIGGER', true);
  for (const name of ['DURATION', 'REPEAT', 'SUMMARY']) context.cardinality(component, name);
  const actionName = action && !hasUnsupportedEncoding(action) ? action.value.toUpperCase() : undefined;
  if (action && !hasUnsupportedEncoding(action)) context.check('ICAL_ALARM_ACTION_VALUE', '提醒动作标记不合法。', 'ACTION', () => {
    if (!/^[a-z0-9-]+$/i.test(scalarText(action))) throw new Error();
  });
  if (actionName === 'DISPLAY' || actionName === 'EMAIL') context.cardinality(component, 'DESCRIPTION', true);
  const forbidden = actionName === 'DISPLAY' ? ['SUMMARY', 'ATTENDEE', 'ATTACH']
    : actionName === 'AUDIO' ? ['SUMMARY', 'DESCRIPTION', 'ATTENDEE'] : [];
  for (const name of forbidden) {
    if (properties(component, name).length) context.issue('ICAL_ALARM_ACTION_PROPERTY', '属性不适用于此提醒动作。', name);
  }
  if (actionName === 'EMAIL') {
    context.cardinality(component, 'SUMMARY', true);
    if (!properties(component, 'ATTENDEE').length) context.issue('ICAL_ALARM_ATTENDEE_REQUIRED', '邮件提醒缺少接收地址。', 'ATTENDEE');
  } else if (actionName === 'AUDIO') {
    context.cardinality(component, 'ATTACH');
  } else if (actionName !== undefined && actionName !== 'DISPLAY') {
    context.issue('ICAL_ALARM_ACTION_UNSUPPORTED', '无法完整确认此提醒动作的语义。', 'ACTION', 'unsupported');
  }
  const durations = properties(component, 'DURATION');
  const repeats = properties(component, 'REPEAT');
  if (durations.length !== repeats.length) {
    context.issue('ICAL_ALARM_REPEAT_PAIR', '重复提醒的时长和次数必须成对出现。', 'REPEAT');
  }
  for (const trigger of properties(component, 'TRIGGER')) {
    if (hasUnsupportedEncoding(trigger)) continue;
    // 与旧编辑器共用触发检查；每项独立执行，不使兄弟提醒失去诊断。
    context.check('ICAL_ALARM_VALUE', '提醒触发值或参数不合法。', 'TRIGGER', () => {
      if (parameter(trigger, 'VALUE')?.toUpperCase() === 'DATE-TIME') context.time(trigger);
      validateAlarmTrigger(validationTimeProperty(trigger), value => {
        validateResourceDuration({ ...trigger, value }, context, false);
      });
    });
    context.check('ICAL_ALARM_TIME_DEPENDENCY', '相对提醒缺少所需父组件时间。', 'TRIGGER', () => {
      if ((parameter(trigger, 'VALUE')?.toUpperCase() ?? 'DURATION') !== 'DURATION') return;
      const related = parameter(trigger, 'RELATED')?.toUpperCase() ?? 'START';
      const start = properties(parent, 'DTSTART').length > 0;
      const end = properties(parent, parent.name === 'VEVENT' ? 'DTEND' : 'DUE').length > 0 ||
        (start && properties(parent, 'DURATION').length > 0);
      if ((related === 'START' && !start) || (related === 'END' && !end)) throw new Error();
    });
  }
}

export function validateResourceTimezone(component: Component, context: CalendarValidation): void {
  childProperties(component, ['TZID', 'LAST-MODIFIED', 'TZURL'], context);
  const tzid = context.cardinality(component, 'TZID', true);
  if (tzid && !hasUnsupportedEncoding(tzid)) context.check('ICAL_TIMEZONE_ID', '时区标识不合法。', 'TZID', () => {
    if (!scalarText(tzid)) throw new Error();
  });
  for (const name of ['LAST-MODIFIED', 'TZURL']) context.cardinality(component, name);
  if (!component.children.some(child => ['STANDARD', 'DAYLIGHT'].includes(child.name))) {
    context.issue('ICAL_TIMEZONE_OBSERVANCE_REQUIRED', '时区缺少标准时间或夏令时间定义。');
  }
}

export function validateResourceObservance(component: Component, context: CalendarValidation): void {
  childProperties(component, ['DTSTART', 'TZOFFSETFROM', 'TZOFFSETTO', 'RRULE', 'RDATE', 'EXDATE', 'TZNAME', 'COMMENT'], context);
  const startProperty = context.cardinality(component, 'DTSTART', true);
  let start: ReturnType<typeof timeFromProperty> | undefined;
  if (startProperty && !hasUnsupportedEncoding(startProperty)) context.check('ICAL_TIMEZONE_START', '时区转换开始必须为不带时区的本地日期时间。', 'DTSTART', () => {
    start = timeFromProperty(startProperty);
    if (start.kind !== 'floating') throw new Error();
  });
  for (const name of ['TZOFFSETFROM', 'TZOFFSETTO']) {
    const property = context.cardinality(component, name, true);
    if (property && !hasUnsupportedEncoding(property)) context.check('ICAL_TIMEZONE_OFFSET', '时区偏移格式或范围不合法。', name, () => {
      context.type(property, 'UTC-OFFSET');
      if (!/^[+-]\d{4}(?:\d{2})?$/.test(property.value) ||
          Number(property.value.slice(1, 3)) > 23 || Number(property.value.slice(3, 5)) > 59 ||
          Number(property.value.slice(5) || '0') > 59 || /^-0000(?:00)?$/.test(property.value)) throw new Error();
    });
  }
  context.cardinality(component, 'RRULE');
  for (const rule of properties(component, 'RRULE')) validateResourceRule(rule, start, context, true);
  for (const name of ['RDATE', 'EXDATE']) {
    for (const property of properties(component, name)) {
      if (hasUnsupportedEncoding(property)) continue;
      context.check(name === 'RDATE' ? 'ICAL_TIMEZONE_RDATE' : 'ICAL_TIMEZONE_EXDATE',
        '时区转换日期必须为不带时区的本地日期时间。', name, () => {
          for (const value of property.value.split(',')) {
            const time = context.time({ ...property, value });
            if (time && time.kind !== 'floating') throw new Error();
          }
        });
    }
  }
}
