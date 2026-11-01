import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { DavClient, DavConflictError, DavError } from '../dist/dav/index.js';
import { buildCalendarComponent, parseCalendar, updateCalendarComponent } from '../dist/ical/index.js';
import { buildContact, parseContact, updateContact } from '../dist/vcard/index.js';

async function service(t) {
  const stored = new Map();
  const failures = [];
  let version = 0;
  const server = http.createServer(async (req, res) => {
    try {
      const resource = stored.get(req.url);
      let data = '';
      for await (const chunk of req) data += chunk;
      if (req.method === 'PUT') {
        if ((req.headers['if-none-match'] === '*' && resource) ||
          (req.headers['if-match'] && req.headers['if-match'] !== resource?.etag)) {
          res.writeHead(412).end();
          return;
        }
        const etag = `"${++version}"`;
        stored.set(req.url, { data, etag, contentType: req.headers['content-type'] });
        res.writeHead(resource ? 204 : 201, { ETag: etag }).end();
      } else if (!resource) {
        res.writeHead(404).end();
      } else if (req.method === 'GET') {
        res.writeHead(200, { ETag: resource.etag, 'Content-Type': resource.contentType }).end(resource.data);
      } else if (req.method === 'DELETE') {
        if (req.headers['if-match'] !== resource.etag) res.writeHead(412).end();
        else { stored.delete(req.url); res.writeHead(204).end(); }
      } else res.writeHead(405).end();
    } catch (error) {
      failures.push(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    assert.deepEqual(failures, []);
  });
  return new DavClient({ baseUrl: `http://127.0.0.1:${server.address().port}/` });
}

for (const kind of ['calendar', 'contact']) {
  test(`${kind}: new content APIs compose with create/update/conflict/delete without stale overwrites`, async t => {
    const client = await service(t);
    const path = kind === 'calendar' ? '/synthetic.ics' : '/synthetic.vcf';
    const contentType = kind === 'calendar' ? 'text/calendar' : 'text/vcard';
    const original = kind === 'calendar'
      ? buildCalendarComponent({ kind: 'VEVENT', uid: 'synthetic-event', summary: '合成事件',
        properties: ['DTSTART:20261102T090000Z', 'DTEND:20261102T100000Z', 'X-OPAQUE:keep'],
        alarms: ['BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:合成提醒\r\nEND:VALARM\r\n'] })
      : buildContact({ name: '合成联系人', uid: 'synthetic-contact',
        properties: ['N:合成;联系人;;;', 'item1.EMAIL;TYPE=work:one@example.invalid',
          'item2.EMAIL;TYPE=home:two@example.invalid', 'X-OPAQUE:keep'] });
    const initialEtag = await client.create(path, original, contentType);
    const read = await client.get(path);
    assert.equal(read.etag, initialEtag);
    assert.equal(read.data, original);
    const changed = kind === 'calendar'
      ? updateCalendarComponent(read.data, { kind: 'VEVENT', uid: 'synthetic-event' }, { summary: '已修改事件' })
      : updateContact(read.data, { name: '已修改联系人' });
    if (kind === 'calendar') {
      const parsed = parseCalendar(changed).components[0];
      assert.equal(parsed.uid, 'synthetic-event');
      assert.equal(parsed.summary, '已修改事件');
      assert.equal(parsed.alarms.length, 1);
    } else {
      const parsed = parseContact(changed);
      assert.equal(parsed.uid, 'synthetic-contact');
      assert.equal(parsed.name, '已修改联系人');
      assert.equal(parsed.properties.filter(property => property.name === 'EMAIL').length, 2);
    }
    assert.ok(changed.includes('X-OPAQUE:keep'));
    const currentEtag = await client.update(path, changed, read.etag, contentType);
    assert.notEqual(currentEtag, initialEtag);
    await assert.rejects(client.update(path, 'stale write', initialEtag, contentType), DavConflictError);
    await assert.rejects(client.delete(path, initialEtag), DavConflictError);
    assert.equal((await client.get(path)).data, changed, 'stale writes and deletes preserve current content');
    await client.delete(path, currentEtag);
    await assert.rejects(client.get(path), error => error instanceof DavError && error.status === 404);
  });
}
