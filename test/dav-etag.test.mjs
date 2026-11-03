import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { DavClient, DavConflictError } from '../dist/dav/index.js';

async function fixture(t) {
  const state = { resource: { data: 'initial', etag: '"v1"' } };
  const requests = [];
  const failures = [];
  let version = 1;
  const server = http.createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push({ method: req.method, headers: req.headers, body });
      const resource = state.resource;
      if (req.method === 'GET') {
        if (!resource) res.writeHead(404).end();
        else res.writeHead(200, { ETag: resource.etag }).end(resource.data);
        return;
      }
      // If-Match: * checks existence, not the version: model the actual bypass.
      if (!resource || (req.headers['if-match'] !== '*' && req.headers['if-match'] !== resource.etag)) {
        res.writeHead(412).end();
      } else if (req.method === 'PUT') {
        state.resource = { data: body, etag: `"v${++version}"` };
        res.writeHead(204, { ETag: state.resource.etag }).end();
      } else if (req.method === 'DELETE') {
        state.resource = null;
        res.writeHead(204).end();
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
  const client = new DavClient({ baseUrl: `http://127.0.0.1:${server.address().port}/` });
  return { client, requests, state };
}

test('conditional updates and deletes reject non-single-strong ETags before HTTP', async t => {
  const { client, requests, state } = await fixture(t);
  const invalid = [
    '*', 'W/"SYNTHETIC-PRIVATE"', '"one", "two"', '* , "two"', 'unquoted', '"',
    '', '  ', undefined, null, 123, {}, ' "tag"', '"tag" ', '"tag"\n', '"tag"\r\n',
    '"ta\ng"', '"ta\tg"', '"ta\u0000g"', '"ta\u007fg"', '"非Latin1"',
  ];
  for (const etag of invalid) {
    for (const operation of [() => client.update('/item', 'unsafe', etag, 'text/plain'),
      () => client.delete('/item', etag)]) {
      await assert.rejects(operation(), error => error instanceof TypeError &&
        /strong ETag/.test(error.message) && !error.message.includes('PRIVATE') && error.cause === undefined);
    }
  }
  assert.equal(requests.length, 0);
  assert.deepEqual(state.resource, { data: 'initial', etag: '"v1"' });
});

test('opaque single strong ETags are passed unchanged, including comma and obs-text', async t => {
  const { client, requests, state } = await fixture(t);
  for (const etag of ['"v1"', '""', '"tag,with,commas"', '"tag\\backslash"', '"opaque-\x80\xff"']) {
    state.resource = { data: 'before', etag };
    const read = await client.get('/item');
    assert.equal(read.etag, etag);
    const updated = await client.update('/item', 'after', read.etag, 'text/plain');
    assert.equal(requests.at(-1).headers['if-match'], etag);
    assert.equal(state.resource.data, 'after');
    await client.delete('/item', updated);
    assert.equal(requests.at(-1).headers['if-match'], updated);
    assert.equal(state.resource, null);
  }
});

test('normal strong ETag conflicts still reject stale writes and deletes without overwriting', async t => {
  const { client, state } = await fixture(t);
  const old = await client.get('/item');
  state.resource = { data: 'newer concurrent content', etag: '"concurrent"' };
  await assert.rejects(client.update('/item', 'stale', old.etag, 'text/plain'), DavConflictError);
  await assert.rejects(client.delete('/item', old.etag), DavConflictError);
  assert.deepEqual(state.resource, { data: 'newer concurrent content', etag: '"concurrent"' });
  const fresh = await client.get('/item');
  const next = await client.update('/item', 'fresh edit', fresh.etag, 'text/plain');
  assert.equal(state.resource.data, 'fresh edit');
  await client.delete('/item', next);
  assert.equal(state.resource, null);
});
