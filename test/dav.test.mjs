import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { DavClient, DavConflictError, DavError, DavProtocolError } from '../dist/dav/index.js';
import { updateEventSummary } from '../dist/ical/index.js';
import { updateContactName } from '../dist/vcard/index.js';

const namespaces = 'xmlns:z="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:ab="urn:ietf:params:xml:ns:carddav"';
const calendar = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//davkit//synthetic//EN',
  'BEGIN:VTIMEZONE', 'TZID:Test/Zone', 'X-OPAQUE:keep-zone', 'END:VTIMEZONE',
  'BEGIN:VEVENT', 'UID:synthetic-event', 'DTSTART:20261102T090000Z',
  'RRULE:FREQ=DAILY;COUNT=2', 'SUMMARY;LANGUAGE=zh:原始事件', 'X-OPAQUE:a\\,b',
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:保留提醒', 'END:VALARM',
  'END:VEVENT', 'BEGIN:VEVENT', 'UID:synthetic-event', 'RECURRENCE-ID:20261103T090000Z',
  'DTSTART:20261103T100000Z', 'SUMMARY:例外标题', 'END:VEVENT', 'END:VCALENDAR', '',
].join('\r\n');
const contact = [
  'BEGIN:VCARD', 'VERSION:4.0', 'UID:synthetic-contact', 'FN;LANGUAGE=zh:原始姓名',
  'N:合成;联系人;;;', 'item1.EMAIL;TYPE=work:synthetic@example.invalid',
  'item1.X-ABLABEL:工作', 'X-OPAQUE;LABEL="A: B; C":a\\,b', 'END:VCARD', '',
].join('\r\n');

function multistatus(responses) {
  return `<z:multistatus ${namespaces}>${responses}</z:multistatus>`;
}

function response(href, properties, extra = '') {
  return `<z:response><z:href>${href}</z:href><z:propstat><z:prop>${properties}</z:prop>` +
    `<z:status>HTTP/1.1 200 OK</z:status></z:propstat>${extra}</z:response>`;
}

async function fixture(t) {
  const requests = [];
  const errors = [];
  const resources = new Map([
    ['/homes/calendars/team%20one/item%20one.ics', { data: calendar, etag: '"initial"', type: 'text/calendar' }],
    ['/homes/books/team%20one/item%20one.vcf', { data: contact, etag: '"initial"', type: 'text/vcard' }],
  ]);
  const overrides = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push({ method: req.method, path: req.url, headers: req.headers, body });
      if (overrides.has(req.url)) {
        overrides.get(req.url)(req, res);
        return;
      }
      const resource = resources.get(req.url);
      if (req.method === 'GET' && resource) {
        res.writeHead(200, { ETag: resource.etag, 'Content-Type': resource.type }).end(resource.data);
      } else if (req.method === 'PUT') {
        if ((req.headers['if-none-match'] === '*' && resource) ||
          (req.headers['if-match'] && req.headers['if-match'] !== resource?.etag)) {
          res.writeHead(412).end('synthetic private body');
        } else {
          const etag = '"written"';
          resources.set(req.url, { data: body, etag, type: req.headers['content-type'] });
          res.writeHead(resource ? 204 : 201, { ETag: etag }).end();
        }
      } else if (req.method === 'PROPFIND' && req.url === '/dav/') {
        res.writeHead(207).end(multistatus(response('/dav/',
          '<z:current-user-principal><z:href>../users/synthetic/</z:href></z:current-user-principal>')));
      } else if (req.method === 'PROPFIND' && req.url === '/users/synthetic/') {
        res.writeHead(207).end(multistatus(response(req.url,
          '<cal:calendar-home-set><z:href>../../homes/calendars/</z:href></cal:calendar-home-set>' +
          '<ab:addressbook-home-set><z:href>../../homes/books/</z:href></ab:addressbook-home-set>')));
      } else if (req.method === 'PROPFIND' && ['/homes/calendars/', '/homes/books/'].includes(req.url)) {
        const calendarHome = req.url.includes('calendars');
        const kind = calendarHome ? 'cal:calendar' : 'ab:addressbook';
        const other = calendarHome ? 'ab:addressbook' : 'cal:calendar';
        const properties = `<z:resourcetype><z:collection/><${kind}/></z:resourcetype>` +
          '<z:displayname>合成 &amp; 测试</z:displayname>' +
          (calendarHome ? '<cal:supported-calendar-component-set><cal:comp name="VEVENT"/>' +
            '<cal:comp name="VTODO"/></cal:supported-calendar-component-set>' : '');
        const failedProperty = '<z:propstat><z:prop><z:displayname>错误标题</z:displayname></z:prop>' +
          '<z:status>HTTP/1.1 404 Not Found</z:status></z:propstat>';
        res.writeHead(207).end(multistatus(
          response('.', '<z:resourcetype><z:collection/></z:resourcetype>') +
          response('team%20one/', properties, failedProperty) +
          response(`${req.url}team%20one/`, properties) +
          response('other/', `<z:resourcetype><${other}/></z:resourcetype>`) +
          response('folder/', '<z:resourcetype><z:collection/></z:resourcetype>')));
      } else if (req.method === 'REPORT') {
        const isCalendar = req.url.includes('calendars');
        const data = isCalendar ? calendar : contact;
        const dataTag = isCalendar ? 'cal:calendar-data' : 'ab:address-data';
        const href = isCalendar ? 'item%20one.ics' : 'item%20one.vcf';
        res.writeHead(207).end(multistatus(response(href,
          `<z:getetag>&quot;initial&quot;</z:getetag><${dataTag}><![CDATA[${data}]]></${dataTag}>`)));
      } else {
        res.writeHead(404).end('synthetic private body');
      }
    } catch (error) {
      errors.push(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.deepEqual(errors, []);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests, resources, overrides };
}

for (const kind of ['calendar', 'addressbook']) {
  test(`${kind}: discover → query → get → edit → conditional update and conflict`, async (t) => {
    const f = await fixture(t);
    const client = new DavClient({
      baseUrl: `${f.origin}/dav/`, basicAuth: { username: 'synthetic', password: 'not-a-real-secret' },
    });
    assert.equal(f.requests.length, 0, 'constructor must not perform I/O');
    const collections = await client.discover(kind);
    assert.equal(collections.length, 1);
    const collection = collections[0];
    const home = kind === 'calendar' ? 'calendars' : 'books';
    assert.equal(collection.url, `${f.origin}/homes/${home}/team%20one/`);
    assert.equal(collection.displayName, '合成 & 测试');
    assert.deepEqual(collection.components, kind === 'calendar' ? ['VEVENT', 'VTODO'] : []);
    const listed = await client.query(collection.url, kind);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].etag, '"initial"');
    assert.ok(listed[0].data.includes('X-OPAQUE'));
    const resource = await client.get(listed[0].url);
    assert.equal(resource.data, kind === 'calendar' ? calendar : contact);
    const edited = kind === 'calendar'
      ? updateEventSummary(resource.data, { uid: 'synthetic-event' }, '新标题,含换行\n第二行')
      : updateContactName(resource.data, '新姓名,合成');
    assert.equal(await client.update(resource.url, edited, resource.etag, resource.contentType), '"written"');
    assert.equal((await client.get(resource.url)).data, edited);
    await assert.rejects(client.update(resource.url, 'must not overwrite', resource.etag, resource.contentType),
      (error) => error instanceof DavConflictError && error.status === 412 && !error.message.includes('private'));
    assert.equal((await client.get(resource.url)).data, edited);
    const count = f.requests.length;
    await assert.rejects(client.update(resource.url, 'invalid', '', resource.contentType), /ETag/);
    assert.equal(f.requests.length, count, 'missing ETag must not issue a write');

    const createdUrl = new URL(kind === 'calendar' ? 'new.ics' : 'new.vcf', collection.url).href;
    assert.equal(await client.create(createdUrl, edited, resource.contentType), '"written"');
    await assert.rejects(client.create(createdUrl, 'must not overwrite', resource.contentType), DavConflictError);
    assert.equal((await client.get(createdUrl)).data, edited);
    const puts = f.requests.filter((request) => request.method === 'PUT');
    assert.equal(puts[0].headers['if-match'], '"initial"');
    assert.equal(puts[0].headers['if-none-match'], undefined);
    assert.equal(puts[2].headers['if-none-match'], '*');
    assert.equal(puts[2].headers['if-match'], undefined);
    assert.deepEqual(f.requests.slice(0, 4).map(({ method, headers }) => [method, headers.depth]),
      [['PROPFIND', '0'], ['PROPFIND', '0'], ['PROPFIND', '1'], ['REPORT', '1']]);
    assert.ok(f.requests[3].body.includes(kind === 'calendar' ? 'calendar-query' : 'addressbook-query'));
    const expectedAuth = `Basic ${Buffer.from('synthetic:not-a-real-secret').toString('base64')}`;
    assert.ok(f.requests.every(({ headers }) => headers.authorization === expectedAuth));
  });
}

test('HTTP failures, malformed XML, unsuccessful propstats and embedded statuses do not succeed', async (t) => {
  const f = await fixture(t);
  const client = new DavClient({ baseUrl: f.origin });
  for (const status of [401, 403, 404, 429, 500]) {
    f.overrides.set(`/http-${status}`, (_req, res) => res.writeHead(status).end('PRIVATE-CONTENT'));
    await assert.rejects(client.get(`/http-${status}`), (error) =>
      error instanceof DavError && error.status === status && error.method === 'GET' &&
      !error.message.includes('PRIVATE-CONTENT'));
  }
  const cases = [
    ['malformed', '<z:multistatus xmlns:z="DAV:"><PRIVATE-CONTENT>', DavProtocolError],
    ['wrong-root-namespace', '<multistatus xmlns="not-dav"/>', DavProtocolError],
    ['wrong-property-namespace', multistatus(response('/x', '<calendar-data xmlns="not-caldav">x</calendar-data>')), DavProtocolError],
    ['missing-href', multistatus('<z:response/>'), DavProtocolError],
    ['resource-failure', multistatus('<z:response><z:href>/x</z:href><z:status>HTTP/1.1 404 Not Found</z:status></z:response>'), DavError],
    ['failed-data', multistatus('<z:response><z:href>/x</z:href><z:propstat><z:prop><cal:calendar-data>PRIVATE-CONTENT</cal:calendar-data></z:prop>' +
      '<z:status>HTTP/1.1 403 Forbidden</z:status></z:propstat></z:response>'), DavProtocolError],
    ['bad-status', multistatus(response('/x', '<cal:calendar-data>x</cal:calendar-data>').replace('HTTP/1.1 200 OK', '200')), DavProtocolError],
  ];
  for (const [name, xml, errorClass] of cases) {
    f.overrides.set(`/${name}`, (_req, res) => res.writeHead(207).end(xml));
    await assert.rejects(client.query(`/${name}`, 'calendar'), (error) =>
      error instanceof errorClass && !error.message.includes('PRIVATE-CONTENT'), name);
  }
  f.overrides.set('/empty', (_req, res) => res.writeHead(207).end(multistatus('')));
  assert.deepEqual(await client.query('/empty', 'calendar'), []);
  f.overrides.set('/accepted-not-completed', (_req, res) => res.writeHead(202).end());
  await assert.rejects(client.update('/accepted-not-completed', calendar, '"v1"', 'text/calendar'), DavError);
});

test('same-origin boundary and redirect refusal prevent credential forwarding', async (t) => {
  const f = await fixture(t);
  const other = await fixture(t);
  const client = new DavClient({ baseUrl: `${f.origin}/dav/`, basicAuth: { username: 'u', password: 'p' } });
  await assert.rejects(client.get(`${other.origin}/private`), /same-origin/);
  assert.equal(other.requests.length, 0);
  f.overrides.set('/redirect', (_req, res) => res.writeHead(302, { Location: `${other.origin}/private` }).end());
  await assert.rejects(client.get('/redirect'), (error) => error instanceof DavError && error.status === 302);
  assert.equal(other.requests.length, 0);
  f.overrides.set('/foreign-href', (_req, res) => res.writeHead(207).end(multistatus(
    response(`${other.origin}/private`, '<cal:calendar-data>synthetic</cal:calendar-data>'))));
  await assert.rejects(client.query('/foreign-href', 'calendar'), /same-origin/);
  assert.equal(other.requests.length, 0);
});

test('response stream failures are sanitized and cannot replace HTTP status or successful writes', async () => {
  const privateError = new Error('SYNTHETIC-PRIVATE-BODY');
  function clientFor(status) {
    return new DavClient({ baseUrl: 'https://synthetic.invalid/', fetch: async () =>
      new Response(new ReadableStream({ start(controller) { controller.error(privateError); } }),
        { status, headers: { ETag: '"written"' } }) });
  }
  await assert.rejects(clientFor(412).update('/x', 'new', '"old"', 'text/calendar'), DavConflictError);
  await assert.rejects(clientFor(500).get('/x'), (error) => error instanceof DavError && error.status === 500);
  for (const [method, operation] of [
    ['GET', () => clientFor(200).get('/x')],
    ['REPORT', () => clientFor(207).query('/x', 'calendar')],
    ['PROPFIND', () => clientFor(207).discover('calendar')],
  ]) {
    await assert.rejects(operation(), (error) => error instanceof DavError && error.status === null &&
      error.method === method && !error.message.includes('PRIVATE-BODY') && error.cause === undefined);
  }
  assert.equal(await clientFor(201).create('/x', 'new', 'text/calendar'), '"written"');
});

test('transport errors do not expose endpoint credentials or underlying messages', async () => {
  const client = new DavClient({ baseUrl: 'https://synthetic.invalid/', fetch: async () => {
    throw new Error('PRIVATE-CREDENTIALS');
  } });
  await assert.rejects(client.get('/'), (error) => error instanceof DavError && error.status === null &&
    !error.message.includes('PRIVATE-CREDENTIALS'));
});
