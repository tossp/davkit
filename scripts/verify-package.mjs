import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'davkit-package-'));
const metadata = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
function run(command, args, cwd) {
  const environment = { ...process.env };
  // npm 12 exports allow-scripts from npm run, but rejects it on a child install.
  // Consumer installs below explicitly disable every lifecycle script.
  delete environment.npm_config_allow_scripts;
  return execFileSync(command, args, { cwd, env: environment, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

try {
  run('npm', ['run', 'build'], root);
  const packed = Object.values(JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', temporary], root)))[0];
  const files = packed.files.map(file => file.path);
  for (const module of ['dav', 'ical', 'vcard']) {
    assert.ok(files.includes(`dist/${module}/index.js`));
    assert.ok(files.includes(`dist/${module}/index.d.ts`));
  }
  assert.ok(files.includes('LICENSE'));
  assert.ok(files.includes('THIRD_PARTY_NOTICES.md'));
  assert.ok(!files.some(path => /^(src|test|docs|scripts)\//.test(path)));
  const consumer = join(temporary, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  run('npm', ['install', '--ignore-scripts', '--registry=https://registry.npmjs.org', join(temporary, packed.filename)], consumer);
  const runtimeCheck = `
    import assert from 'node:assert/strict';
    import { DavClient, DavConflictError } from 'davkit/dav';
    import { updateEventSummary, parseCalendarTime, parseCalendarDuration,
      buildCalendarComponent, parseCalendar, updateCalendarComponent, expandEvents,
      assertCalendarResourceIdentity, validateCalendarResource } from 'davkit/ical';
    import { updateContactName, buildContact, parseContact, updateContact,
      validateContact } from 'davkit/vcard';
    const client = new DavClient({ baseUrl: 'https://synthetic.invalid/' });
    assert.equal(typeof client.query, 'function');
    assert.equal(typeof client.delete, 'function');
    assert.equal(new DavConflictError('PUT').status, 412);
    const card = 'BEGIN:VCARD\\r\\nVERSION:4.0\\r\\nFN:Old\\r\\nEND:VCARD\\r\\n';
    assert.ok(updateContactName(card, 'New').includes('FN:New'));
    const calendar = 'BEGIN:VCALENDAR\\r\\nVERSION:2.0\\r\\nBEGIN:VEVENT\\r\\nUID:synthetic\\r\\nSUMMARY:Old\\r\\nEND:VEVENT\\r\\nEND:VCALENDAR\\r\\n';
    assert.ok(updateEventSummary(calendar, { uid: 'synthetic' }, 'New').includes('SUMMARY:New'));
    const createdContact = buildContact({ name: 'Initial', uid: 'synthetic-contact',
      properties: ['EMAIL:one@example.invalid', 'EMAIL:two@example.invalid'] });
    const contact = parseContact(updateContact(createdContact, { name: 'Changed' }));
    assert.equal(contact.name, 'Changed');
    assert.equal(contact.properties.filter(property => property.name === 'EMAIL').length, 2);
    const firstContact = parseContact(updateContact(createdContact, { firstProperties: {
      email: 'changed@example.invalid', tel: 'tel:+10000000000', org: ['测试,甲', '研发部'], note: 'Synthetic',
    } }));
    assert.deepEqual(firstContact.properties.filter(p => p.name === 'EMAIL').map(p => p.value),
      ['changed@example.invalid', 'two@example.invalid']);
    assert.deepEqual(firstContact.properties.find(p => p.name === 'ORG').components, [['测试,甲'], ['研发部']]);
    const listed = parseContact(buildContact({ name: 'List', properties: ['NICKNAME:one,two'] }));
    assert.deepEqual(listed.properties.find(p => p.name === 'NICKNAME').items, ['one', 'two']);
    const createdCalendar = buildCalendarComponent({ kind: 'VEVENT', uid: 'synthetic-event', summary: 'Initial',
      properties: ['DTSTART:20261102T090000Z', 'RRULE:FREQ=DAILY;COUNT=2'] });
    const changedCalendar = updateCalendarComponent(createdCalendar,
      { kind: 'VEVENT', uid: 'synthetic-event' }, { summary: 'Changed' });
    assert.equal(parseCalendar(changedCalendar).components[0].summary, 'Changed');
    const occurrences = expandEvents(changedCalendar,
      { start: '20261102T000000Z', end: '20261104T000000Z', timeZone: 'UTC' });
    assert.deepEqual(occurrences.map(occurrence => occurrence.start.value),
      ['20261102T090000Z', '20261103T090000Z']);
    const moved = updateCalendarComponent(createdCalendar, { kind: 'VEVENT', uid: 'synthetic-event' },
      { start: { value: '20261103T100000', tzid: 'Asia/Shanghai' } });
    assert.equal(parseCalendar(moved).components[0].properties.find(p => p.name === 'DTSTART').rawValue,
      '20261103T020000Z');
    assertCalendarResourceIdentity(moved, { kind: 'VEVENT', uid: 'synthetic-event' });
    assert.throws(() => assertCalendarResourceIdentity(moved, { kind: 'VTODO', uid: 'synthetic-event' }));
    assert.equal(parseCalendarTime('20261102T090000').epochMilliseconds, null);
    assert.deepEqual(parseCalendarDuration('P1D'), { days: 1, seconds: 0 });
    assert.deepEqual(parseCalendarDuration('PT24H'), { days: 0, seconds: 86400 });
    assert.deepEqual(validateCalendarResource(changedCalendar), { valid: true, issues: [] });
    const invalidCalendar = changedCalendar.replace('COUNT=2', 'COUNT=2;UNTIL=20261104T090000Z');
    assert.equal(parseCalendar(invalidCalendar).raw, invalidCalendar);
    const calendarValidation = validateCalendarResource(invalidCalendar);
    assert.equal(calendarValidation.valid, false);
    assert.ok(calendarValidation.issues.some(issue => issue.property === 'RRULE'));
    assert.deepEqual(validateContact(createdContact), { valid: true, issues: [] });
    const legacyContact = buildContact({ version: '3.0', name: 'Synthetic',
      properties: ['N:Synthetic;;;;'] });
    assert.deepEqual(validateContact(legacyContact), { valid: true, issues: [] });
    const invalidContact = createdContact.replace('END:VCARD', 'REV:not-a-time\\r\\nEND:VCARD');
    assert.equal(parseContact(invalidContact).raw, invalidContact);
    const contactValidation = validateContact(invalidContact);
    assert.equal(contactValidation.valid, false);
    assert.ok(contactValidation.issues.some(issue => issue.property === 'REV'));
    for (const result of [calendarValidation, contactValidation]) {
      assert.ok(result.issues.every(issue => ['invalid', 'unsupported'].includes(issue.category)));
      assert.ok(!JSON.stringify(result).includes('synthetic'));
      assert.ok(!JSON.stringify(result).includes('not-a-time'));
    }
  `;
  run('node', ['--input-type=module', '--eval', runtimeCheck], consumer);
  run('npm', ['install', '--ignore-scripts', '--save-dev', '--registry=https://registry.npmjs.org',
    `typescript@${metadata.devDependencies.typescript}`, `@types/node@${metadata.devDependencies['@types/node']}`], consumer);
  writeFileSync(join(consumer, 'usage.ts'), `
    import { DavClient, DavConflictError } from 'davkit/dav';
    import type { DavResource, DavQueryOptions } from 'davkit/dav';
    import { updateEventSummary, parseCalendarTime, parseCalendarDuration,
      buildCalendarComponent, parseCalendar, updateCalendarComponent, expandEvents,
      assertCalendarResourceIdentity, validateCalendarResource } from 'davkit/ical';
    import type { CalendarResource, CalendarTime, CalendarDuration, EventOccurrence,
      CalendarTimeInput, CalendarTimeEdit, ContentValidationResult,
      ContentValidationIssue } from 'davkit/ical';
    import { updateContactName, buildContact, parseContact, updateContact,
      validateContact } from 'davkit/vcard';
    import type { Contact, ContactProperty, FirstContactProperties,
      ContentValidationResult as ContactValidationResult } from 'davkit/vcard';
    async function edit(client: DavClient, resource: DavResource): Promise<string | null> {
      if (resource.etag === null) throw new Error('Missing ETag');
      const body: string = updateEventSummary(resource.data, { uid: 'synthetic' }, 'New');
      return client.update(resource.url, body, resource.etag, resource.contentType ?? 'text/calendar');
    }
    const name: string = updateContactName('', 'New');
    const conflict: number | null = new DavConflictError('PUT').status;
    async function remove(client: DavClient, resource: DavResource): Promise<void> {
      if (resource.etag === null) throw new Error('Missing ETag');
      await client.delete(resource.url, resource.etag);
    }
    const query: DavQueryOptions = { component: 'VTODO', start: '20261102T000000Z', uid: 'synthetic' };
    const contact: Contact = parseContact(updateContact(buildContact({ name: 'Initial' }), { name: 'Changed' }));
    const property: ContactProperty | undefined = contact.properties[0];
    const parameter: readonly string[] | undefined = property?.parameters.get('TYPE');
    const components: readonly (readonly string[])[] | undefined = property?.components;
    const items: readonly string[] | undefined = property?.items;
    const first: FirstContactProperties = { email: 'one@example.invalid', tel: null,
      org: ['Synthetic', 'Unit'], note: '' };
    const firstUpdated: string = updateContact(contact.raw, { firstProperties: first });
    const created: string = buildCalendarComponent({ kind: 'VEVENT',
      properties: ['DTSTART:20261102T090000Z'] });
    const calendar: CalendarResource = parseCalendar(created);
    const updated: string = updateCalendarComponent(created,
      { kind: 'VEVENT', uid: calendar.components[0].uid }, { description: null, alarms: [] });
    const occurrences: EventOccurrence[] = expandEvents(updated,
      { start: '20261102T000000Z', end: '20261103T000000Z', timeZone: 'UTC', maxCandidates: 1000 });
    const sourceTime: CalendarTimeInput = { value: '20261102T100000', tzid: 'Asia/Shanghai' };
    const timeEdit: CalendarTimeEdit = sourceTime;
    const moved: string = updateCalendarComponent(updated,
      { kind: 'VEVENT', uid: calendar.components[0].uid }, { start: timeEdit, end: null });
    assertCalendarResourceIdentity(moved, { kind: 'VEVENT', uid: calendar.components[0].uid });
    const time: CalendarTime = parseCalendarTime('20261102', { valueType: 'DATE' });
    const duration: CalendarDuration = parseCalendarDuration('P1D');
    void edit; void name; void conflict; void remove; void query; void parameter;
    const calendarCheck: ContentValidationResult = validateCalendarResource(updated);
    const contactCheck: ContactValidationResult = validateContact(contact.raw);
    const issue: ContentValidationIssue | undefined = calendarCheck.issues[0];
    const category: 'invalid' | 'unsupported' | undefined = issue?.category;
    const path: readonly number[] | undefined = issue?.componentPath;
    void occurrences; void time; void duration; void components; void items; void firstUpdated;
    void calendarCheck; void contactCheck; void category; void path;
  `);
  run(join(consumer, 'node_modules', '.bin', 'tsc'), ['--noEmit', '--strict', '--target', 'ES2023',
    '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--types', 'node', 'usage.ts'], consumer);
  if (process.argv[2]) {
    const output = resolve(root, process.argv[2]);
    mkdirSync(output, { recursive: true });
    copyFileSync(join(temporary, packed.filename), join(output, packed.filename));
  }
  console.log(`Package smoke passed: ${files.length} files; three runtime exports and clean consumer types.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
