import { parseDocument, properties } from '../content/index.js';
import type { Component } from '../content/index.js';
import type { ContentValidationResult } from '../content/validation.js';
import { isCalendarKind } from './model.js';
import { identity, scalarText } from './properties.js';
import { compareTime } from './validation.js';
import { recurrenceIdentity } from './resource-identity.js';
import { CalendarValidation, hasLeapSecond, validationTime as timeFromProperty } from './resource-validation-context.js';
import { hasUnsupportedEncoding, validateResourceProperties } from './resource-validation-properties.js';
import { validateResourceRecurrence } from './resource-validation-recurrence.js';
import { validateResourceAlarm, validateResourceObservance, validateResourceTimezone } from './resource-validation-children.js';

const statuses: Record<string, readonly string[]> = {
  VEVENT: ['TENTATIVE', 'CONFIRMED', 'CANCELLED'],
  VTODO: ['NEEDS-ACTION', 'COMPLETED', 'IN-PROCESS', 'CANCELLED'],
  VJOURNAL: ['DRAFT', 'FINAL', 'CANCELLED'],
};
const singletons = ['UID', 'RECURRENCE-ID', 'DTSTAMP', 'DTSTART', 'DTEND', 'DUE', 'DURATION',
  'SUMMARY', 'LOCATION', 'STATUS', 'LAST-MODIFIED', 'CREATED', 'SEQUENCE', 'PRIORITY',
  'PERCENT-COMPLETE', 'COMPLETED', 'CLASS', 'TRANSP', 'GEO', 'URL', 'ORGANIZER'];
const rootNames = new Set(['VERSION', 'PRODID', 'CALSCALE', 'METHOD']);
const knownComponents = new Set(['VCALENDAR', 'VEVENT', 'VTODO', 'VJOURNAL', 'VALARM',
  'VTIMEZONE', 'STANDARD', 'DAYLIGHT', 'VFREEBUSY']);

function rootValidation(component: Component, context: CalendarValidation): void {
  const version = context.cardinality(component, 'VERSION', true);
  if (version && !hasUnsupportedEncoding(version) && version.value !== '2.0') {
    context.issue('ICAL_VERSION', '日历版本必须为受支持的 2.0。', 'VERSION');
  }
  const prodid = context.cardinality(component, 'PRODID', true);
  if (prodid && !hasUnsupportedEncoding(prodid)) context.check('ICAL_PRODID', '产品标识必须为非空文本。', 'PRODID', () => {
    if (!scalarText(prodid)) throw new Error();
  });
  // 后续日历元数据扩展可以保留，身份不与业务组件 UID 混淆。
  for (const name of ['CALSCALE', 'METHOD', 'UID', 'LAST-MODIFIED', 'URL', 'DESCRIPTION']) context.cardinality(component, name);
  for (const property of component.properties) {
    if (!hasUnsupportedEncoding(property) && rootNames.has(property.name) && ['CALSCALE', 'METHOD'].includes(property.name) && !/^[a-z0-9-]+$/i.test(property.value)) {
      context.issue('ICAL_ROOT_TOKEN', '根属性标记不合法。', property.name);
    }
    if (!hasUnsupportedEncoding(property) && (property.name === 'METHOD' ||
        (property.name === 'CALSCALE' && property.value.toUpperCase() !== 'GREGORIAN'))) {
      context.issue('ICAL_CALENDAR_METHOD_UNSUPPORTED', '无法完整确认日历方法或历法语义。', property.name, 'unsupported');
    }
    if ((singletons.includes(property.name) && !['UID', 'LAST-MODIFIED', 'URL'].includes(property.name)) ||
        ['RRULE', 'RDATE', 'EXDATE', 'EXRULE', 'ACTION', 'TRIGGER', 'REPEAT', 'TZID', 'TZURL',
          'TZNAME', 'TZOFFSETFROM', 'TZOFFSETTO', 'FREEBUSY', 'ATTACH', 'ATTENDEE'].includes(property.name)) {
      context.issue('ICAL_PROPERTY_PLACEMENT', '属性位于不允许的组件。', property.name);
    }
  }
  if (!component.children.length) context.issue('ICAL_COMPONENT_REQUIRED', '日历必须包含组件。');
}

function businessValidation(component: Component, context: CalendarValidation, hasMethod: boolean): void {
  for (const name of singletons) context.cardinality(component, name, name === 'UID' || name === 'DTSTAMP' ||
    (name === 'DTSTART' && component.name === 'VEVENT' && !hasMethod));
  if (component.name !== 'VJOURNAL') context.cardinality(component, 'DESCRIPTION');
  const first = (name: string) => properties(component, name)[0];
  const startProperty = first('DTSTART');
  let start: ReturnType<typeof timeFromProperty> | undefined;
  if (startProperty && !hasUnsupportedEncoding(startProperty)) {
    try { start = timeFromProperty(startProperty); } catch { /* 逐字段检查负责诊断。 */ }
  }
  const endName = component.name === 'VEVENT' ? 'DTEND' : 'DUE';
  const end = first(endName), duration = first('DURATION');
  if (end && duration && component.name !== 'VJOURNAL') {
    context.issue('ICAL_END_DURATION_CONFLICT', '显式结束和时长互斥。', 'DURATION');
  }
  if (end && start && component.name !== 'VJOURNAL') {
    const begin = start;
    context.check('ICAL_TIME_ORDER', '结束必须晚于开始且时间类型必须可比较。', endName, () => {
      if (hasUnsupportedEncoding(end)) return;
      const finish = timeFromProperty(end);
      if ((begin.kind === 'date') !== (finish.kind === 'date')) throw new Error();
      if (hasLeapSecond(startProperty!) || hasLeapSecond(end)) return;
      if (begin.unresolvedReason !== null || finish.unresolvedReason !== null) return;
      if ((begin.epochMilliseconds === null || finish.epochMilliseconds === null) &&
          (begin.kind !== finish.kind || begin.tzid !== finish.tzid)) {
        context.issue('ICAL_TIME_COMPARISON_UNSUPPORTED', '无法比较不同的未解析时钟。', endName, 'unsupported');
        return;
      }
      if (compareTime(begin, finish) <= 0) throw new Error();
    });
  }
  if (duration) {
    if (!startProperty) context.issue('ICAL_DURATION_START_REQUIRED', '组件时长需要开始时间。', 'DURATION');
    else if (start) {
      const begin = start;
      context.check('ICAL_DURATION_START_TYPE', '全天开始需要整日时长。', 'DURATION', () => {
        if (hasUnsupportedEncoding(duration)) return;
        if (begin.kind === 'date' && !/^\+?P(?:\d+W|\d+D)$/.test(duration.value)) throw new Error();
      });
    }
  }
  for (const property of component.properties) {
    const name = property.name;
    if (rootNames.has(name) || ['TZID', 'TZNAME', 'TZURL', 'TZOFFSETFROM', 'TZOFFSETTO', 'ACTION', 'TRIGGER', 'REPEAT', 'FREEBUSY'].includes(name) ||
        (component.name !== 'VEVENT' && ['DTEND', 'TRANSP'].includes(name)) ||
        (component.name !== 'VTODO' && ['DUE', 'COMPLETED', 'PERCENT-COMPLETE'].includes(name)) ||
        (component.name === 'VJOURNAL' && ['DURATION', 'LOCATION', 'GEO', 'PRIORITY', 'RESOURCES'].includes(name))) {
      context.issue('ICAL_PROPERTY_PLACEMENT', '属性位于不允许的组件。', name);
    }
    if (hasUnsupportedEncoding(property)) continue;
    if (name === 'STATUS' && !statuses[component.name]?.includes(property.value.toUpperCase())) {
      context.issue('ICAL_STATUS', '组件状态不合法。', name);
    }
    if (name === 'CLASS' && !['PUBLIC', 'PRIVATE', 'CONFIDENTIAL'].includes(property.value.toUpperCase())) {
      context.issue('ICAL_CLASS_UNSUPPORTED', '无法确认扩展访问分类的语义。', name, 'unsupported');
    }
    if (name === 'TRANSP' && !['OPAQUE', 'TRANSPARENT'].includes(property.value.toUpperCase())) {
      context.issue('ICAL_TRANSP', '时间透明度不合法。', name);
    }
  }
  validateResourceRecurrence(component, context);
}

/**
 * 离线检查整份候选，不修改原文、不展开发生项。
 * 时区仅检查格式与内在约束；无法解释的时钟引用、范围例外等返回 unsupported。
 */
export function validateCalendarResource(raw: string): ContentValidationResult {
  const context = new CalendarValidation([]);
  let root: Component;
  try { root = parseDocument(raw, 'VCALENDAR').root; }
  catch {
    context.issue('ICAL_STRUCTURE', '日历结构无法解析，不能确认整份资源。');
    return { valid: false, issues: context.issues };
  }
  const identities = new Set<string>();
  const clocks = new Map<string, string>();
  const masters = new Map<string, Component>();
  const identityKinds = new Map<string, string>();
  const timezones = new Set<string>();
  const visit = (component: Component, parent: Component | undefined, path: readonly number[]): void => {
    const at = context.at(path);
    validateResourceProperties(component, at);
    if (!parent) rootValidation(component, at);
    else {
      let allowed: boolean;
      if (parent === root) allowed = isCalendarKind(component.name) || component.name === 'VTIMEZONE';
      else if (parent.name === 'VTIMEZONE') allowed = ['STANDARD', 'DAYLIGHT'].includes(component.name);
      else allowed = ['VEVENT', 'VTODO'].includes(parent.name) && component.name === 'VALARM';
      if (!allowed) {
        at.issue(knownComponents.has(component.name) && component.name !== 'VFREEBUSY' ? 'ICAL_COMPONENT_PLACEMENT' : 'ICAL_COMPONENT_UNSUPPORTED',
          '组件位置不合法或其语义无法确认。', undefined,
          knownComponents.has(component.name) && component.name !== 'VFREEBUSY' ? 'invalid' : 'unsupported');
      }
      if (isCalendarKind(component.name)) {
        businessValidation(component, at, properties(root, 'METHOD').length > 0);
        at.check('ICAL_COMPONENT_IDENTITY', '组件身份不合法、重复或无法比较。', 'UID', () => {
          const uidProperty = properties(component, 'UID')[0];
          if (uidProperty && hasUnsupportedEncoding(uidProperty)) return;
          const selected = identity(component);
          const previousKind = identityKinds.get(selected.uid);
          if (previousKind !== undefined && previousKind !== component.name) throw new Error();
          identityKinds.set(selected.uid, component.name);
          const group = JSON.stringify([component.name, selected.uid]);
          let key = 'master';
          if (selected.recurrence) {
            if (hasUnsupportedEncoding(selected.recurrence) || hasLeapSecond(selected.recurrence)) return;
            const time = timeFromProperty(selected.recurrence);
            if (time.unresolvedReason !== null && time.unresolvedReason !== 'unknown-timezone') return;
            const parameters = new Map(selected.recurrence.parameters);
            parameters.delete('RANGE'); // RANGE 已独立报告；不影响同一实例的去重。
            const recurrence = recurrenceIdentity({ ...selected.recurrence, parameters });
            const clock = clocks.get(group);
            if (clock !== undefined && clock !== recurrence.clock) {
              at.issue('ICAL_IDENTITY_CLOCK_UNSUPPORTED', '无法比较混合时钟的例外身份。', 'RECURRENCE-ID', 'unsupported');
            }
            clocks.set(group, recurrence.clock);
            key = recurrence.key;
          }
          const unique = JSON.stringify([group, key]);
          if (identities.has(unique)) throw new Error();
          identities.add(unique);
          if (!selected.recurrence) masters.set(group, component);
        });
      } else if (component.name === 'VTIMEZONE') {
        validateResourceTimezone(component, at);
        const tzid = properties(component, 'TZID')[0];
        if (tzid && !hasUnsupportedEncoding(tzid)) at.check('ICAL_TIMEZONE_ID', '时区标识不合法或重复。', 'TZID', () => {
          const id = scalarText(tzid);
          if (!id || timezones.has(id)) throw new Error();
          timezones.add(id);
        });
      } else if (['STANDARD', 'DAYLIGHT'].includes(component.name)) validateResourceObservance(component, at);
      else if (component.name === 'VALARM') validateResourceAlarm(component, parent, at);
    }
  };
  const pending: { component: Component; parent: Component | undefined; path: number[] }[] = [
    { component: root, parent: undefined, path: [] },
  ];
  // 队列继续读取新增项，深层扩展不消耗递归调用栈。
  for (const current of pending) {
    visit(current.component, current.parent, current.path);
    current.component.children.forEach((child, index) => {
      pending.push({ component: child, parent: current.component, path: [...current.path, index] });
    });
  }
  // 比较例外和主件的日期类型，包含先出现例外的资源。
  root.children.forEach((component, index) => {
    if (!isCalendarKind(component.name) || !properties(component, 'RECURRENCE-ID').length) return;
    const at = context.at([index]);
    const uidProperty = properties(component, 'UID')[0];
    if (uidProperty && hasUnsupportedEncoding(uidProperty)) return;
    at.check('ICAL_EXCEPTION_MASTER_TYPE', '例外身份与主件开始的日期类型不一致。', 'RECURRENCE-ID', () => {
      const selected = identity(component);
      const master = masters.get(JSON.stringify([component.name, selected.uid]));
      const masterStart = master && properties(master, 'DTSTART')[0];
      if (masterStart && selected.recurrence && !hasUnsupportedEncoding(masterStart) &&
          !hasUnsupportedEncoding(selected.recurrence) &&
          (timeFromProperty(masterStart).kind === 'date') !== (timeFromProperty(selected.recurrence).kind === 'date')) throw new Error();
    });
  });
  return { valid: context.issues.length === 0, issues: context.issues };
}
