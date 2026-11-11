import type { Component, Property } from '../content/index.js';
import { isText, parameter, scalarText, validatePropertySyntax } from './properties.js';
import { CalendarDurationMagnitudeError, parseCalendarDuration } from './duration.js';
import { CalendarValidation } from './resource-validation-context.js';

const text = new Set(['UID', 'SUMMARY', 'DESCRIPTION', 'LOCATION', 'COMMENT', 'CONTACT',
  'CATEGORIES', 'RESOURCES', 'PRODID', 'STATUS', 'CLASS', 'TRANSP', 'ACTION', 'RELATED-TO', 'TZID', 'TZNAME']);
const times = new Set(['DTSTART', 'DTEND', 'DUE', 'RECURRENCE-ID', 'DTSTAMP', 'LAST-MODIFIED', 'CREATED', 'COMPLETED']);
const integers: Record<string, readonly [number, number]> = {
  SEQUENCE: [0, 2147483647], PRIORITY: [0, 9], 'PERCENT-COMPLETE': [0, 100], REPEAT: [0, 2147483647],
};
const uris = new Set(['URL', 'TZURL', 'ORGANIZER', 'ATTENDEE']);
const tokens = new Set(['VERSION', 'CALSCALE', 'METHOD']);
const recurrence = new Set(['RRULE', 'EXRULE', 'RDATE', 'EXDATE']);
const utcTimes = new Set(['DTSTAMP', 'LAST-MODIFIED', 'CREATED', 'COMPLETED']);
const valueTypes: Record<string, readonly string[]> = {
  RRULE: ['RECUR'], EXRULE: ['RECUR'], RDATE: ['DATE', 'DATE-TIME', 'PERIOD'],
  EXDATE: ['DATE', 'DATE-TIME'], DURATION: ['DURATION'], GEO: ['FLOAT'],
  TZOFFSETFROM: ['UTC-OFFSET'], TZOFFSETTO: ['UTC-OFFSET'],
  TRIGGER: ['DURATION', 'DATE-TIME'], ATTACH: ['URI', 'BINARY'],
};

/** 只使用已解析的声明元数据，不读取或解码属性内容。 */
function declaredTypes(component: Component, name: string): readonly string[] | undefined {
  if (text.has(name) || tokens.has(name)) return ['TEXT'];
  if (['STANDARD', 'DAYLIGHT'].includes(component.name) && ['DTSTART', 'RDATE', 'EXDATE'].includes(name)) return ['DATE-TIME'];
  if (utcTimes.has(name)) return ['DATE-TIME'];
  if (times.has(name)) return ['DATE', 'DATE-TIME'];
  if (integers[name] !== undefined) return ['INTEGER'];
  if (uris.has(name)) return [['ORGANIZER', 'ATTENDEE'].includes(name) ? 'CAL-ADDRESS' : 'URI'];
  return valueTypes[name];
}

export function integerValue(property: Property, min: number, max: number, context: CalendarValidation): void {
  context.type(property, 'INTEGER');
  if (!/^[+-]?\d+$/.test(property.value)) throw new Error();
  const value = Number(property.value);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error();
}

export function validateResourceDuration(property: Property, context: CalendarValidation, positive = true): void {
  context.type(property, 'DURATION');
  try {
    const duration = parseCalendarDuration(property.value);
    if (positive && (duration.days < 0 || duration.seconds < 0 || !(duration.days || duration.seconds))) throw new Error();
  } catch (error) {
    if (!(error instanceof CalendarDurationMagnitudeError) || (positive && property.value.startsWith('-'))) throw error;
    context.issue('ICAL_DURATION_MAGNITUDE_UNSUPPORTED', '时长超出本机安全数值表示范围。', property.name, 'unsupported');
  }
}

function uri(property: Property, context: CalendarValidation): void {
  context.type(property, ['ATTENDEE', 'ORGANIZER'].includes(property.name) ? 'CAL-ADDRESS' : 'URI');
  if (!/^[a-z][a-z0-9+.-]*:[^\s\u0000-\u001f\u007f]+$/i.test(property.value) ||
      /%(?![a-f0-9]{2})/i.test(property.value)) throw new Error();
  if (!URL.canParse(property.value)) throw new Error();
}

export function hasUnsupportedEncoding(property: Property): boolean {
  const encoding = property.parameters.get('ENCODING');
  const binaryAttachment = property.name === 'ATTACH' && property.parameters.get('VALUE')?.[0]?.toUpperCase() === 'BINARY' &&
    encoding?.length === 1 && encoding[0]?.toUpperCase() === 'BASE64';
  const charset = property.parameters.get('CHARSET');
  return (property.parameters.has('ENCODING') && !binaryAttachment) ||
    (charset !== undefined && (charset.length !== 1 || charset[0]?.toUpperCase() !== 'UTF-8'));
}

/** 全部属性逐项检查，受管字段不依赖其他业务或重复规则的成功。 */
export function validateResourceProperties(component: Component, context: CalendarValidation): void {
  for (const property of component.properties) {
    const name = property.name;
    const allowed = declaredTypes(component, name);
    context.check('ICAL_PROPERTY_SYNTAX', '属性语法不合法。', name, () => {
      validatePropertySyntax(property);
      if (/^[^;]*\./.test(property.prefix)) throw new Error();
    });
    context.check('ICAL_PROPERTY_PARAMETER', '已知属性参数的数量或位置不合法。', name, () => {
      if (property.parameters.has('VALUE')) parameter(property, 'VALUE');
      if (!allowed) return;
      for (const parameterName of ['TZID', 'RELATED', 'RANGE']) {
        if (property.parameters.has(parameterName)) parameter(property, parameterName);
      }
      if (property.parameters.has('TZID') && parameter(property, 'VALUE')?.toUpperCase() === 'DATE') throw new Error();
      if (property.name === 'TRIGGER') {
        const related = parameter(property, 'RELATED');
        if (related !== undefined && (parameter(property, 'VALUE')?.toUpperCase() === 'DATE-TIME' ||
            !['START', 'END'].includes(related.toUpperCase()))) throw new Error();
      }
      if (property.name === 'ATTACH' && parameter(property, 'VALUE')?.toUpperCase() === 'BINARY' &&
          property.parameters.has('ENCODING')) parameter(property, 'ENCODING');
      if (property.parameters.has('TZID') && !['DTSTART', 'DTEND', 'DUE', 'RECURRENCE-ID', 'RDATE', 'EXDATE'].includes(name)) throw new Error();
      if (property.parameters.has('RELATED') && name !== 'TRIGGER') throw new Error();
      if (property.parameters.has('RANGE') && name !== 'RECURRENCE-ID') throw new Error();
    });
    if (allowed) context.check('ICAL_PROPERTY_VALUE_TYPE', '属性声明的值类型不适用于此字段。', name, () => context.type(property, allowed));
    if (hasUnsupportedEncoding(property)) {
      context.issue('ICAL_ENCODING_UNSUPPORTED', '无法确认旧编码属性的语义。', name, 'unsupported');
      continue;
    }
    if (text.has(name)) {
      context.check('ICAL_TEXT_VALUE', '文本值或类型不合法。', name, () => scalarText(property));
    } else if (times.has(name)) {
      const time = context.time(property);
      if (time && utcTimes.has(name) && time.kind !== 'utc') {
        context.issue('ICAL_UTC_REQUIRED', '修订或完成时间必须为 UTC 日期时间。', name);
      }
    } else if (integers[name]) {
      const [min, max] = integers[name];
      context.check('ICAL_INTEGER_VALUE', '整数值或范围不合法。', name, () => integerValue(property, min, max, context));
    } else if (name === 'DURATION') {
      context.check('ICAL_DURATION_VALUE', '时长必须为正且类型正确。', name, () => { validateResourceDuration(property, context); });
    } else if (uris.has(name)) {
      context.check('ICAL_URI_VALUE', '地址值或类型不合法。', name, () => uri(property, context));
    } else if (name === 'ATTACH') {
      context.check('ICAL_ATTACHMENT_VALUE', '附件值或类型不合法。', name, () => {
        const type = parameter(property, 'VALUE')?.toUpperCase() ?? 'URI';
        if (type === 'URI') uri(property, context);
        else if (type === 'BINARY') {
          if (parameter(property, 'ENCODING')?.toUpperCase() !== 'BASE64' ||
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(property.value)) throw new Error();
        } else throw new Error();
      });
    } else if (name === 'GEO') {
      context.check('ICAL_GEO_VALUE', '地理坐标值或类型不合法。', name, () => {
        context.type(property, 'FLOAT');
        const parts = property.value.split(';');
        if (parts.length !== 2 || parts.some(v => !/^[+-]?\d+(?:\.\d+)?$/.test(v)) ||
            Math.abs(Number(parts[0])) > 90 || Math.abs(Number(parts[1])) > 180) throw new Error();
      });
    } else if (name === 'REQUEST-STATUS') {
      context.issue('ICAL_REQUEST_STATUS_UNSUPPORTED', '无法完整确认请求状态语义。', name, 'unsupported');
    } else if (tokens.has(name)) {
      context.check('ICAL_TOKEN_TYPE', '日历标记属性类型不合法。', name, () => context.type(property, 'TEXT'));
    } else if (!recurrence.has(name) && !['TRIGGER', 'TZOFFSETFROM', 'TZOFFSETTO'].includes(name) && isText(property)) {
      // 未知 IANA/X 属性允许保留；显式文本仍检查转义和编码。
      context.check('ICAL_TEXT_VALUE', '文本值或类型不合法。', name, () => scalarText(property));
    }
  }
}
