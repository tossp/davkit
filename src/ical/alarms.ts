import { parseDocument, properties, singleProperty } from '../content/index.js';
import type { Component, Document, Property } from '../content/index.js';
import type { ContentEdit } from '../content/edit.js';
import type { CalendarComponentKind } from './model.js';
import { parseCalendarDuration } from './duration.js';
import { isText, parameter, scalarText, validatePropertySyntax } from './properties.js';
import { timeFromProperty } from './time.js';

/** 共享触发值检查，不负责父组件时间依赖。 */
export function validateAlarmTrigger(
  trigger: Property, duration: (value: string) => unknown = parseCalendarDuration,
): void {
  const type = parameter(trigger, 'VALUE')?.toUpperCase() ?? 'DURATION';
  if (type === 'DURATION') {
    duration(trigger.value);
    const related = parameter(trigger, 'RELATED')?.toUpperCase();
    if (related !== undefined && related !== 'START' && related !== 'END') {
      throw new Error('Invalid TRIGGER RELATED parameter');
    }
    if (trigger.parameters.has('TZID')) throw new Error('Relative TRIGGER cannot have TZID');
  } else if (type === 'DATE-TIME') {
    if (timeFromProperty(trigger).kind !== 'utc' || trigger.parameters.has('RELATED')) {
      throw new Error('Absolute alarm TRIGGER must be UTC without RELATED');
    }
  } else throw new Error('Unsupported alarm TRIGGER value type');
}

/** Validate new complete VALARM input; stored unknown alarms remain opaque. */
export function validateAlarm(raw: string): void {
  const { root } = parseDocument(raw, 'VALARM');
  if (root.children.length) throw new Error('VALARM must not contain nested components');
  for (const property of root.properties) {
    validatePropertySyntax(property);
    if (isText(property)) scalarText(property);
  }
  const action = singleProperty(root, 'ACTION');
  scalarText(action);
  if (!/^[a-z0-9-]+$/i.test(action.value)) throw new Error('Invalid alarm ACTION');
  const trigger = singleProperty(root, 'TRIGGER');
  validateAlarmTrigger(trigger);
  if (action.value.toUpperCase() === 'DISPLAY') scalarText(singleProperty(root, 'DESCRIPTION'));
  const durations = properties(root, 'DURATION');
  const repeats = properties(root, 'REPEAT');
  if (durations.length > 1 || repeats.length > 1 || durations.length !== repeats.length) {
    throw new Error('Alarm DURATION and REPEAT must occur together exactly once');
  }
  if (durations[0] && repeats[0]) {
    const durationType = parameter(durations[0], 'VALUE');
    const repeatType = parameter(repeats[0], 'VALUE');
    if ((durationType && durationType.toUpperCase() !== 'DURATION') ||
        (repeatType && repeatType.toUpperCase() !== 'INTEGER')) {
      throw new Error('Invalid alarm DURATION or REPEAT value type');
    }
    const duration = parseCalendarDuration(durations[0].value);
    if (duration.days < 0 || duration.seconds < 0 || (!duration.days && !duration.seconds)) {
      throw new Error('Alarm repeat DURATION must be positive');
    }
    if (!/^\d+$/.test(repeats[0].value) || !Number.isSafeInteger(Number(repeats[0].value))) {
      throw new Error('Alarm REPEAT must be a nonnegative integer');
    }
  }
}

export function alarmText(
  kind: CalendarComponentKind, alarms: readonly string[], newline: string,
): string {
  if (kind === 'VJOURNAL' && alarms.length) throw new Error('VJOURNAL cannot add VALARM');
  return alarms.map(raw => {
    validateAlarm(raw);
    return raw + (raw.endsWith('\n') ? '' : newline);
  }).join('');
}

/** All offsets belong to the original document; property and alarm edits apply together. */
export function alarmEdits(
  document: Document, component: Component, kind: CalendarComponentKind,
  alarms: readonly string[],
): ContentEdit[] {
  const text = alarmText(kind, alarms, document.newline);
  const existing = component.children.filter(child => child.name === 'VALARM');
  const edits: ContentEdit[] = existing.map((alarm, index) => ({
    start: alarm.begin.start, end: alarm.end.end, text: index === 0 ? text : '',
  }));
  if (!existing.length && text) {
    edits.push({ start: component.end.start, end: component.end.start, text });
  }
  return edits;
}
