import { properties } from '../content/index.js';
import type { Component, Property } from '../content/index.js';
import type { ContentValidationIssue } from '../content/validation.js';
import { parameter } from './properties.js';
import { timeFromProperty } from './time.js';
import type { CalendarTime } from './time.js';

export function hasLeapSecond(property: Property): boolean {
  return /T\d{4}60Z?$/i.test(property.value);
}

/** 闰秒仅用于其余字段的语法检查，不宣称得到了对应瞬间。 */
export function validationTimeProperty(property: Property): Property {
  return hasLeapSecond(property) ? { ...property, value: property.value.replace(/60(Z?)$/i, '59$1') } : property;
}

export function validationTime(property: Property): CalendarTime {
  return timeFromProperty(validationTimeProperty(property));
}

/** 每次调用独立收集安全诊断；异常文本永不进入结果。 */
export class CalendarValidation {
  constructor(readonly path: readonly number[], readonly issues: ContentValidationIssue[] = []) {}
  at(path: readonly number[]): CalendarValidation {
    return new CalendarValidation(path, this.issues);
  }
  issue(code: string, message: string, property?: string, category: 'invalid' | 'unsupported' = 'invalid'): void {
    this.issues.push({ code, category, message, componentPath: [...this.path],
      ...(property === undefined ? {} : { property }) });
  }
  check(code: string, message: string, property: string | undefined, operation: () => void): boolean {
    try { operation(); return true; }
    catch { this.issue(code, message, property); return false; }
  }
  cardinality(component: Component, name: string, required = false): Property | undefined {
    const matches = properties(component, name);
    if (matches.length > 1) this.issue('ICAL_DUPLICATE_PROPERTY', '单值属性重复。', name);
    if (required && !matches.length) this.issue('ICAL_REQUIRED_PROPERTY', '缺少必需属性。', name);
    return matches[0];
  }
  type(property: Property, expected: string | readonly string[]): void {
    const value = parameter(property, 'VALUE');
    const allowed = typeof expected === 'string' ? [expected] : expected;
    if (value !== undefined && !allowed.includes(value.toUpperCase())) throw new Error();
  }
  time(property: Property): CalendarTime | undefined {
    let result: CalendarTime | undefined;
    this.check('ICAL_TIME_VALUE', '日期时间的值或参数不合法。', property.name, () => {
      // RFC 允许闰秒，但本库没有闰秒时间线；先检查其余日期字段。
      const leap = hasLeapSecond(property);
      result = validationTime(property);
      if (leap) this.issue('ICAL_LEAP_SECOND_UNSUPPORTED', '无法确认闰秒时间语义。', property.name, 'unsupported');
      if (result.unresolvedReason !== null) {
        this.issue('ICAL_TIMEZONE_UNRESOLVED', '无法安全确认时区时间语义。', property.name, 'unsupported');
      }
    });
    return result;
  }
}
