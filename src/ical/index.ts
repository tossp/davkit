import {
  assertTextProperty, decodeText, parseDocument, properties, replaceText, singleProperty,
} from '../content/index.js';

/** Replace only one event's SUMMARY; recurrenceId matches the unfolded raw value. */
export function updateEventSummary(
  raw: string,
  selector: { uid: string; recurrenceId?: string },
  summary: string,
): string {
  const document = parseDocument(raw, 'VCALENDAR');
  const matches = document.root.children.filter(component => {
    if (component.name !== 'VEVENT') return false;
    const uid = singleProperty(component, 'UID');
    assertTextProperty(uid);
    if (decodeText(uid.value) !== selector.uid) return false;
    const recurrence = properties(component, 'RECURRENCE-ID');
    if (recurrence.length > 1) throw new Error('Duplicate RECURRENCE-ID property');
    return selector.recurrenceId === undefined
      ? recurrence.length === 0
      : recurrence.length === 1 && recurrence[0]?.value === selector.recurrenceId;
  });
  const event = matches[0];
  if (matches.length !== 1 || !event) throw new Error('Expected exactly one matching VEVENT');
  return replaceText(document, singleProperty(event, 'SUMMARY'), summary);
}

export { parseCalendarTime } from './time.js';
export type { CalendarTime, CalendarTimeOptions } from './time.js';
export type { CalendarTimeEdit, CalendarTimeInput } from './time-edit.js';
export { parseCalendarDuration } from './duration.js';
export type { CalendarDuration } from './duration.js';

export { parseCalendar } from './model.js';
export { assertCalendarResourceIdentity } from './resource-identity.js';
export { validateCalendarResource } from './resource-validation.js';
export type { ContentValidationResult, ContentValidationIssue } from '../content/validation.js';
export type {
  CalendarResource, CalendarProperty, CalendarComponent, CalendarAlarm, CalendarComponentKind,
} from './model.js';
export { buildCalendarComponent, updateCalendarComponent } from './component.js';
export type {
  BuildCalendarComponentOptions, CalendarComponentSelector, CalendarComponentEdit,
} from './component.js';

export { expandEvents } from './expand.js';
export type { EventOccurrence, ExpandEventsOptions } from './expand.js';
