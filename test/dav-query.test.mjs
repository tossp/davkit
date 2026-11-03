import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { DavClient, DavConflictError, DavError, DavProtocolError } from '../dist/dav/index.js';
import { updateEventSummary } from '../dist/ical/index.js';
import { updateContactName } from '../dist/vcard/index.js';

const DAV = 'DAV:';
const CAL = 'urn:ietf:params:xml:ns:caldav';
const CARD = 'urn:ietf:params:xml:ns:carddav';
const ns = `xmlns:d="${DAV}" xmlns:c="${CAL}" xmlns:a="${CARD}"`;
const multi = (body) => `<d:multistatus ${ns}>${body}</d:multistatus>`;
const propstat = (properties, status = 200) => `<d:propstat><d:prop>${properties}</d:prop>` +
  `<d:status>HTTP/1.1 ${status} Synthetic</d:status></d:propstat>`;
const row = (href, properties, extra = '') => `<d:response><d:href>${href}</d:href>` +
  `${propstat(properties)}${extra}</d:response>`;
const data = (raw, kind = 'calendar') => `<d:getetag>&quot;v1&quot;</d:getetag>` +
  (kind === 'calendar' ? `<c:calendar-data><![CDATA[${raw}]]></c:calendar-data>` :
    `<a:address-data><![CDATA[${raw}]]></a:address-data>`);
const calendar = (uid, component = 'VEVENT') =>
  `BEGIN:VCALENDAR\r\nBEGIN:${component}\r\nUID:${uid}\r\nEND:${component}\r\nEND:VCALENDAR\r\n`;
const collection = (kind) => `<d:resourcetype><d:collection/>` +
  (kind === 'calendar' ? '<c:calendar/>' : '<a:addressbook/>') + '</d:resourcetype>' +
  '<d:displayname>Synthetic &amp; collection</d:displayname>' +
  '<c:supported-calendar-component-set><c:comp name="VEVENT"/><c:comp name="VTODO"/></c:supported-calendar-component-set>';

async function fixture(t, handle = (_request, res) => res.writeHead(207).end(multi(''))) {
  const requests = [];
  const failures = [];
  const server = http.createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = { method: req.method, path: req.url, headers: req.headers, body };
      requests.push(request);
      handle(request, res);
    } catch (error) {
      failures.push(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.deepEqual(failures, []);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, requests, client: new DavClient({ baseUrl: `${origin}/configured/` }) };
}

function xml(body) {
  return new DOMParser({ onError() { throw new Error('Invalid request XML'); } })
    .parseFromString(body, 'application/xml').documentElement;
}
function children(parent, namespace, name) {
  return Array.from(parent.childNodes).filter((node) => node.nodeType === 1 &&
    node.namespaceURI === namespace && node.localName === name);
}
function one(parent, namespace, name) {
  const result = children(parent, namespace, name);
  assert.equal(result.length, 1, `${namespace} ${name}`);
  return result[0];
}

for (const component of ['VEVENT', 'VTODO', 'VJOURNAL']) {
  test(`CalDAV ${component}: XML namespaces and intersection of time + exact UID`, async (t) => {
    const uid = `a<&>"'\r🙂`;
    const f = await fixture(t);
    // UID with a CR is a legal XML text value and must survive XML normalization.
    await f.client.query('/cal/', 'calendar', {
      component, start: '20261101T000000Z', end: '20261102T000000Z', uid,
    });
    const request = f.requests[0];
    assert.equal(request.method, 'REPORT');
    assert.equal(request.headers.depth, '1');
    assert.match(request.headers['content-type'], /^application\/xml/);
    const root = xml(request.body);
    assert.equal(root.namespaceURI, CAL);
    assert.equal(root.localName, 'calendar-query');
    const prop = one(root, DAV, 'prop');
    one(prop, DAV, 'getetag');
    assert.equal(one(prop, CAL, 'calendar-data').childNodes.length, 0, 'raw data, no expansion');
    const vcal = one(one(root, CAL, 'filter'), CAL, 'comp-filter');
    assert.equal(vcal.getAttribute('name'), 'VCALENDAR');
    const comp = one(vcal, CAL, 'comp-filter');
    assert.equal(comp.getAttribute('name'), component);
    const range = one(comp, CAL, 'time-range');
    assert.equal(range.getAttribute('start'), '20261101T000000Z');
    assert.equal(range.getAttribute('end'), '20261102T000000Z');
    const uidFilter = one(comp, CAL, 'prop-filter');
    assert.equal(uidFilter.getAttribute('name'), 'UID');
    const match = one(uidFilter, CAL, 'text-match');
    assert.equal(match.textContent, uid);
    assert.equal(match.getAttribute('collation'), 'i;octet');
    assert.equal(match.hasAttribute('match-type'), false, 'CardDAV-only attribute must not leak into CalDAV');
  });
}

test('CardDAV FN substring has an explicit contains matcher and XML-escaped text', async (t) => {
  const raw = 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Synthetic\r\nEND:VCARD\r\n';
  const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(row('one.vcf', data(raw, 'addressbook')))));
  const text = `A<&>"'🙂`;
  const result = await f.client.query('/books/', 'addressbook', { text });
  assert.equal(result[0].url, `${f.origin}/books/one.vcf`);
  assert.equal(result[0].data, raw.replace(/\r\n/g, '\n'), 'XML line ending normalization');
  const root = xml(f.requests[0].body);
  assert.equal(root.namespaceURI, CARD);
  assert.equal(root.localName, 'addressbook-query');
  one(one(root, DAV, 'prop'), CARD, 'address-data');
  const filter = one(root, CARD, 'filter');
  assert.equal(filter.getAttribute('test'), 'allof');
  const fn = one(filter, CARD, 'prop-filter');
  assert.equal(fn.getAttribute('name'), 'FN');
  const match = one(fn, CARD, 'text-match');
  assert.equal(match.getAttribute('match-type'), 'contains');
  assert.equal(match.getAttribute('collation'), 'i;unicode-casemap');
  assert.equal(match.textContent, text);
  assert.equal(children(root, CAL, 'filter').length, 0);
});

test('GET supplies source text for preservation-sensitive edits after XML-normalized queries', async t => {
  for (const kind of ['calendar', 'addressbook']) {
    const opaque = 'X-OPAQUE:keep\r\n folded';
    const raw = kind === 'calendar'
      ? calendar('synthetic').replace('END:VEVENT', `SUMMARY:old\r\n${opaque}\r\nEND:VEVENT`)
      : `BEGIN:VCARD\r\nVERSION:4.0\r\nFN:old\r\n${opaque}\r\nEND:VCARD\r\n`;
    const f = await fixture(t, (req, res) => {
      if (req.method === 'REPORT') res.writeHead(207).end(multi(row('/item', data(raw, kind))));
      else if (req.method === 'GET') res.writeHead(200, { ETag: '"v2"' }).end(raw);
      else res.writeHead(204).end();
    });
    const [listed] = await f.client.query('/collection/', kind);
    assert.equal(listed.data, raw.replace(/\r\n/g, '\n'));
    const source = await f.client.get(listed.url);
    assert.equal(source.data, raw);
    const changed = kind === 'calendar'
      ? updateEventSummary(source.data, { uid: 'synthetic' }, 'new')
      : updateContactName(source.data, 'new');
    await f.client.update(source.url, changed, source.etag, kind === 'calendar' ? 'text/calendar' : 'text/vcard');
    assert.equal(f.requests.at(-1).body, raw.replace(kind === 'calendar' ? 'SUMMARY:old' : 'FN:old',
      kind === 'calendar' ? 'SUMMARY:new' : 'FN:new'));
    assert.equal(f.requests.at(-1).headers['if-match'], '"v2"', 'write uses the GET version, not the earlier REPORT version');
  }
});

test('CardDAV UID and FN intersect using a required collation without retries', async (t) => {
  const uid = `uid<&>"'🙂`;
  const raw = `BEGIN:VCARD\r\nVERSION:4.0\r\nUID;VALUE=text:${uid}\r\nEND:VCARD\r\n`;
  const f = await fixture(t, (req, res) => {
    const props = children(one(xml(req.body), CARD, 'filter'), CARD, 'prop-filter');
    const uidProp = props.find(prop => prop.getAttribute('name') === 'UID');
    if (one(uidProp, CARD, 'text-match').getAttribute('collation') !== 'i;unicode-casemap') {
      res.writeHead(403).end();
    } else res.writeHead(207).end(multi(row('one.vcf', data(raw, 'addressbook'))));
  });
  const text = `FN<&>"'🙂`;
  for (const options of [{ uid, text }, { uid }]) {
    const result = await f.client.query('/books/', 'addressbook', options);
    assert.equal(result[0].data, raw.replace(/\r\n/g, '\n'), 'identity projection does not require FN or modify data');
    const root = xml(f.requests.at(-1).body);
    assert.equal(root.namespaceURI, CARD);
    const filter = one(root, CARD, 'filter');
    assert.equal(filter.getAttribute('test'), 'allof');
    const props = children(filter, CARD, 'prop-filter');
    assert.equal(props.length, options.text === undefined ? 1 : 2);
    const uidProp = props.find((prop) => prop.getAttribute('name') === 'UID');
    assert.ok(uidProp);
    const uidMatch = one(uidProp, CARD, 'text-match');
    assert.equal(uidMatch.getAttribute('collation'), 'i;unicode-casemap');
    assert.equal(uidMatch.getAttribute('match-type'), 'equals');
    assert.equal(uidMatch.textContent, uid);
    if (options.text !== undefined) {
      const fnProp = props.find((prop) => prop.getAttribute('name') === 'FN');
      assert.ok(fnProp);
      const fnMatch = one(fnProp, CARD, 'text-match');
      assert.equal(fnMatch.getAttribute('collation'), 'i;unicode-casemap');
      assert.equal(fnMatch.getAttribute('match-type'), 'contains');
      assert.equal(fnMatch.textContent, text);
    }
  }
  assert.equal(f.requests.length, 2, 'one request per query, no capability probes or retries');
});

test('CardDAV UID refinement excludes case variants and substrings across vCard TEXT versions', async t => {
  const uid = 'abc,def;ghi\\j';
  const card = (version, property) => `BEGIN:VCARD\r\nVERSION:${version}\r\n${property}\r\nEND:VCARD\r\n`;
  const raws = [
    card('3.0', 'UID:prefix-abc\\,def\\;ghi\\\\j-suffix'),
    card('3.0', 'UID:ABC\\,def\\;ghi\\\\j'),
    card('3.0', 'UID:abc\\,de\r\n f\\;ghi\\\\j'),
    card('4.0', 'UID;VALUE=text:abc\\,def\\;ghi\\\\j'),
  ];
  const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(
    raws.map((raw, i) => row(`item${i}.vcf`, data(raw, 'addressbook'))).join(''))));
  const result = await f.client.query('/books/', 'addressbook', { uid });
  assert.deepEqual(result.map(resource => resource.url), [`${f.origin}/books/item2.vcf`, `${f.origin}/books/item3.vcf`]);
  assert.equal(result[0].data, raws[2].replace(/\r\n/g, '\n'));
});

test('CardDAV 4.0 URI identity is literal while explicit TEXT identity is decoded', async t => {
  for (const prefix of ['UID', 'UID;VALUE=uri', 'UID;CHARSET=UTF-8;VALUE=URI']) {
    const uid = 'urn:synthetic:AbC%2fpart\\nraw';
    const card = value => `BEGIN:VCARD\r\nVERSION:4.0\r\n${prefix}:${value}\r\nFN;VALUE=INTEGER:7\r\nEND:VCARD\r\n`;
    const raws = [card(uid.toLowerCase()), card(uid)];
    const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(
      raws.map((raw, i) => row(`item${i}.vcf`, data(raw, 'addressbook'))).join(''))));
    const result = await f.client.query('/books/', 'addressbook', { uid });
    assert.deepEqual(result.map(resource => resource.url), [`${f.origin}/books/item1.vcf`]);
  }
});

test('CardDAV explicit UID projection rejects invalid identities without leaking or partial results', async t => {
  const good = 'BEGIN:VCARD\r\nVERSION:4.0\r\nUID:exact\r\nEND:VCARD\r\n';
  const cases = [
    good.replace('END:VCARD', 'X-PRIVATE:SYNTHETIC-PRIVATE'), good + good,
    good.replace('VERSION:4.0', 'VERSION:2.1'), good.replace('VERSION:4.0\r\n', ''),
    good.replace('UID:exact', 'UID:exact\r\nUID:SYNTHETIC-PRIVATE'),
    good.replace('UID:exact', 'X-PRIVATE:SYNTHETIC-PRIVATE'), good.replace('UID:exact', 'UID:  '),
    ...['VALUE=INTEGER', 'VALUE=URI,TEXT', 'ENCODING=B', 'CHARSET=PRIVATE'].map(parameter =>
      good.replace('UID:exact', `UID;${parameter}:exact`)),
    good.replace('4.0', '3.0').replace('UID:exact', 'UID;VALUE=URI:exact'),
  ];
  for (const raw of cases) {
    const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(
      row('good.vcf', data(good, 'addressbook')) + row('bad.vcf', data(raw, 'addressbook')))));
    await assert.rejects(f.client.query('/books/', 'addressbook', { uid: 'exact' }), error =>
      error instanceof DavProtocolError && error.message === 'Invalid addressbook resource identity' && error.cause === undefined);
  }
});

test('calendar UID exact refinement excludes substring, case differences and nested/wrong components', async (t) => {
  const uid = 'abc,def;ghi\\j';
  const raws = [
    calendar('prefix-abc,def;ghi\\j-suffix'), calendar('ABC,def;ghi\\j'),
    calendar('abc\\,def\\;ghi\\\\j', 'VTODO'),
    calendar('wrong').replace('END:VEVENT', `BEGIN:VALARM\r\nUID:${uid}\r\nEND:VALARM\r\nEND:VEVENT`),
    calendar('abc\\,de\r\n f\\;ghi\\\\j'),
  ];
  const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(
    raws.map((raw, i) => row(`item${i}.ics`, data(raw))).join(''))));
  const result = await f.client.query('/cal/', 'calendar', { uid });
  assert.equal(result.length, 1);
  assert.equal(result[0].url, `${f.origin}/cal/item4.ics`);
  assert.equal(result[0].data, raws[4].replace(/\r\n/g, '\n'), 'UID projection must not alter XML-decoded data');
  const root = xml(f.requests[0].body);
  const comp = one(one(one(root, CAL, 'filter'), CAL, 'comp-filter'), CAL, 'comp-filter');
  assert.equal(comp.getAttribute('name'), 'VEVENT', 'calendar filter default');
});

test('UID refinement supports all calendar components and quoted property parameters', async (t) => {
  for (const component of ['VEVENT', 'VTODO', 'VJOURNAL']) {
    const raw = calendar('exact', component).replace('UID:exact', 'UID;X-LABEL="a:b":exact');
    const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(row('one.ics', data(raw)))));
    const result = await f.client.query('/cal/', 'calendar', { component, uid: 'exact' });
    assert.equal(result.length, 1);
    assert.equal(result[0].data, raw.replace(/\r\n/g, '\n'));
  }
});

test('explicit calendar UID queries reject malformed structure and missing/duplicate identities without leaking content', async (t) => {
  const good = calendar('exact');
  const cases = [
    good.replace('END:VCALENDAR', 'X-PRIVATE:SYNTHETIC-PRIVATE'),
    good.replace('END:VCALENDAR', 'END:VTODO'),
    good.replace('END:VEVENT', 'SYNTHETIC-PRIVATE\r\nEND:VEVENT'),
    good + calendar('SYNTHETIC-PRIVATE'),
    good.replace('UID:exact', 'UID:exact\r\nUID:SYNTHETIC-PRIVATE'),
    good.replace('UID:exact', 'X-PRIVATE:SYNTHETIC-PRIVATE'),
    good.replace('UID:exact', 'UID:'),
    good.replace('UID:exact', 'UID;VALUE=URI:exact'),
    good.replace('UID:exact', 'UID;ENCODING=QUOTED-PRINTABLE:exact'),
    good.replace('UID:exact', 'UID;CHARSET=PRIVATE:exact'),
    good.replace('END:VCALENDAR', 'BEGIN:VEVENT\r\nX-PRIVATE:SYNTHETIC-PRIVATE\r\nEND:VEVENT\r\nEND:VCALENDAR'),
  ];
  for (const raw of cases) {
    const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(row('one.ics', data(raw)))));
    await assert.rejects(f.client.query('/cal/', 'calendar', { uid: 'exact' }), (error) =>
      error instanceof DavProtocolError && error.message === 'Invalid calendar resource identity' &&
      !error.message.includes('PRIVATE') && error.cause === undefined);
  }
  const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(
    row('good.ics', data(good)) + row('broken.ics', data(cases[0])))));
  await assert.rejects(f.client.query('/cal/', 'calendar', { uid: 'exact' }), DavProtocolError,
    'a later bad resource must not become a partial result');
});

test('UID identity projection leaves unrelated date values and returned text untouched', async (t) => {
  const raw = calendar('exact').replace('UID:exact', 'UID:exact\r\nDTSTART:not-a-date\r\nX-UNKNOWN:unchanged');
  const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(row('one.ics', data(raw)))));
  const result = await f.client.query('/cal/', 'calendar', { uid: 'exact' });
  assert.equal(result[0].data, raw.replace(/\r\n/g, '\n'));
});

test('queries without UID do not parse calendar or contact resource content', async (t) => {
  const raw = 'SYNTHETIC-PRIVATE: not a structured content document';
  const f = await fixture(t, (req, res) => res.writeHead(207).end(multi(row('one',
    data(raw, req.path === '/cal/' ? 'calendar' : 'addressbook')))));
  for (const [path, kind, options] of [
    ['/cal/', 'calendar', undefined], ['/cal/', 'calendar', { component: 'VTODO' }],
    ['/books/', 'addressbook', undefined], ['/books/', 'addressbook', { text: 'name' }],
  ]) {
    assert.equal((await f.client.query(path, kind, options))[0].data, raw);
  }
});

test('query validates combinations, XML characters and actual UTC bounds before HTTP', async (t) => {
  const f = await fixture(t);
  const invalid = [
    ['calendar', { text: 'name' }], ['calendar', { uid: 'x', text: 'name' }],
    ...['component', 'start', 'end'].map((key) => ['addressbook', { [key]: 'x' }]),
    ['calendar', { component: 'vevent' }], ['calendar', { component: 'VCALENDAR' }],
    ...['', '20260229T000000Z', '20261131T000000Z', '20261301T000000Z', '20261101T240000Z',
      '20261101T006000Z', '20261101T000060Z', '2026-11-01T00:00:00Z', '20261101',
      '20261101T000000+0000', '00001101T000000Z', '20261101T000000Z\n', '20261101T000000Z"/>'].map((start) => ['calendar', { start }]),
    ['calendar', { start: '20261102T000000Z', end: '20261101T000000Z' }],
    ['calendar', { start: '20261101T000000Z', end: '20261101T000000Z' }],
    ['calendar', { uid: '' }], ['calendar', { uid: ' \t' }], ['calendar', { uid: '\u0000' }],
    ['addressbook', { text: '\ud800' }], ['addressbook', { text: '\ufffe' }],
    ['addressbook', { text: '' }], ['addressbook', { uid: '' }], ['addressbook', { uid: '\u0000' }],
    ['calendar', { start: 123 }], ['calendar', { uid: 123 }],
    ['calendar', { unknown: 'x' }], ['calendar', null], ['calendar', []], ['unknown', {}],
  ];
  for (const [kind, options] of invalid) {
    await assert.rejects(f.client.query('/items/', kind, options), TypeError, JSON.stringify([kind, options]));
  }
  assert.equal(f.requests.length, 0);
  for (const options of [{ start: '20240229T000000Z' }, { end: '20261101T000000Z' }, { component: 'VTODO' }]) {
    await f.client.query('/cal/', 'calendar', options);
  }
  const firstRange = one(one(one(one(xml(f.requests[0].body), CAL, 'filter'), CAL, 'comp-filter'), CAL, 'comp-filter'), CAL, 'time-range');
  assert.equal(firstRange.hasAttribute('end'), false);
  await f.client.query('/cal/', 'calendar');
  await f.client.query('/books/', 'addressbook');
  assert.equal(children(one(one(xml(f.requests[3].body), CAL, 'filter'), CAL, 'comp-filter'), CAL, 'comp-filter').length, 0);
  assert.equal(one(xml(f.requests[4].body), CARD, 'filter').childNodes.length, 0);
});

test('DELETE requires If-Match and only completed 200/204 statuses succeed', async (t) => {
  let deleted = false;
  const f = await fixture(t, (req, res) => {
    const status = Number(req.path.slice(1));
    if (status === 200 || status === 204) deleted = true;
    res.writeHead(status).end('SYNTHETIC-PRIVATE');
  });
  for (const etag of ['', '  ', undefined, null]) await assert.rejects(f.client.delete('/204', etag), /ETag/);
  assert.equal(f.requests.length, 0);
  for (const status of [201, 202, 207, 301, 401, 403, 404, 409, 412, 500]) {
    await assert.rejects(f.client.delete(`/${status}`, '"old"'), (error) =>
      error instanceof (status === 412 ? DavConflictError : DavError) && error.status === status &&
      error.method === 'DELETE' && !error.message.includes('PRIVATE') && error.cause === undefined);
    assert.equal(deleted, false);
  }
  for (const status of [200, 204]) assert.equal(await f.client.delete(`/${status}`, '"old"'), undefined);
  assert.equal(deleted, true);
  for (const req of f.requests) {
    assert.equal(req.method, 'DELETE');
    assert.equal(req.headers['if-match'], '"old"');
    assert.equal(req.headers['if-none-match'], undefined);
    assert.equal(req.body, '');
  }
});

for (const kind of ['calendar', 'addressbook']) {
  test(`${kind}: direct collection and configured collection root discovery`, async (t) => {
    const f = await fixture(t, (req, res) => {
      assert.equal(req.method, 'PROPFIND');
      const requestXml = xml(req.body);
      assert.equal(requestXml.namespaceURI, DAV);
      const props = one(requestXml, DAV, 'prop');
      one(props, DAV, 'resourcetype');
      if (req.path === '/direct/') {
        assert.equal(req.headers.depth, '0');
        res.writeHead(207).end(multi(row('/direct/', collection(kind))));
      } else {
        assert.equal(req.path, '/configured/');
        if (req.headers.depth === '0') {
          res.writeHead(207).end(multi(row('/configured/', '<d:resourcetype><d:collection/></d:resourcetype>')));
        } else {
          assert.equal(req.headers.depth, '1');
          res.writeHead(207).end(multi(row('.', '<d:resourcetype><d:collection/></d:resourcetype>') +
            row('one%20item/', collection(kind), propstat('<d:displayname>PRIVATE-FAILED</d:displayname>', 403)) +
            row('/configured/one%20item/', collection(kind)) +
            row('other/', collection(kind === 'calendar' ? 'addressbook' : 'calendar'))));
        }
      }
    });
    const direct = new DavClient({ baseUrl: `${f.origin}/direct/` });
    assert.equal((await direct.discover(kind))[0].url, `${f.origin}/direct/`);
    assert.equal(f.requests.length, 1);
    const result = await f.client.discover(kind);
    assert.equal(result.length, 1);
    assert.equal(result[0].url, `${f.origin}/configured/one%20item/`);
    assert.equal(result[0].displayName, 'Synthetic & collection');
    assert.deepEqual(result[0].components, ['VEVENT', 'VTODO']);
    assert.equal(f.requests.length, 3, 'only configured paths are queried');
  });
}

test('discovery accepts advertised home-set at endpoint and empty configured roots', async (t) => {
  const f = await fixture(t, (req, res) => {
    if (req.path === '/configured/') {
      assert.equal(req.headers.depth, '0');
      res.writeHead(207).end(multi(row('.', '<c:calendar-home-set><d:href>../home/</d:href></c:calendar-home-set>')));
    } else {
      assert.equal(req.path, '/home/');
      assert.equal(req.headers.depth, '1');
      res.writeHead(207).end(multi(''));
    }
  });
  assert.deepEqual(await f.client.discover('calendar'), []);
  assert.equal(f.requests.length, 2);
});

test('207 failures after a successful row never become partial query/discovery success', async (t) => {
  for (const operation of ['query', 'discover']) {
    for (const status of [403, 404, 412, 500]) {
      const success = operation === 'query' ? data(calendar('exact')) : collection('calendar');
      const failure = `<d:response><d:href>/denied</d:href><d:status>HTTP/1.1 ${status} PRIVATE</d:status></d:response>`;
      const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(row('/ok/', success) + failure)));
      const call = operation === 'query' ? f.client.query('/cal/', 'calendar', { uid: 'exact' }) : f.client.discover('calendar');
      await assert.rejects(call, (error) => error instanceof DavError && error.status === status && !error.message.includes('PRIVATE'));
      assert.equal(f.requests.length, 1);
    }
  }
  const f = await fixture(t, (_req, res) => res.writeHead(207).end(multi(
    row('/ok/', data(calendar('exact'))) + `<d:response><d:href>/denied</d:href>${propstat(data(calendar('PRIVATE')), 403)}</d:response>`)));
  await assert.rejects(f.client.query('/cal/', 'calendar', { uid: 'exact' }), DavProtocolError);
});

test('new discovery paths and DELETE preserve same-origin and redirect boundaries', async (t) => {
  const foreign = await fixture(t);
  const f = await fixture(t, (req, res) => {
    if (req.method === 'DELETE') res.writeHead(302, { Location: `${foreign.origin}/private` }).end();
    else res.writeHead(207).end(multi(row(`${foreign.origin}/private`, collection('calendar'))));
  });
  await assert.rejects(f.client.delete(`${foreign.origin}/private`, '"v1"'), /same-origin/);
  await assert.rejects(f.client.delete('/redirect', '"v1"'), (error) => error.status === 302);
  await assert.rejects(f.client.discover('calendar'), /same-origin/);
  assert.equal(foreign.requests.length, 0);
});

test('discovery does not recover authentication, HTTP or XML failures by guessing paths', async (t) => {
  for (const status of [401, 403, 404, 405, 500]) {
    const f = await fixture(t, (_req, res) => res.writeHead(status).end('PRIVATE'));
    await assert.rejects(f.client.discover('calendar'), (error) => error.status === status);
    assert.equal(f.requests.length, 1);
  }
  const f = await fixture(t, (_req, res) => res.writeHead(207).end('<PRIVATE>'));
  await assert.rejects(f.client.discover('calendar'), DavProtocolError);
  assert.equal(f.requests.length, 1);
});

test('DELETE cleanup failures cannot replace conflict, error status, or successful completion', async () => {
  for (const status of [200, 204, 412, 500]) {
    const client = new DavClient({ baseUrl: 'https://synthetic.invalid/', fetch: async (_url, init) => {
      assert.equal(init.redirect, 'manual');
      return { status, body: { async cancel() { throw new Error('PRIVATE-CLEANUP'); } } };
    } });
    if (status === 200 || status === 204) await client.delete('/x', '"v1"');
    else await assert.rejects(client.delete('/x', '"v1"'), (error) =>
      error instanceof (status === 412 ? DavConflictError : DavError) && error.status === status &&
      !error.message.includes('PRIVATE-CLEANUP'));
  }
});
