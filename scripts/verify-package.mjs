import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  assert.ok(files.includes('THIRD_PARTY_NOTICES.md'));
  assert.ok(!files.some(path => /^(src|test|docs|scripts)\//.test(path)));
  const consumer = join(temporary, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  run('npm', ['install', '--ignore-scripts', '--registry=https://registry.npmjs.org', join(temporary, packed.filename)], consumer);
  const runtimeCheck = `
    import assert from 'node:assert/strict';
    import { DavClient, DavConflictError } from 'davkit/dav';
    import { updateEventSummary } from 'davkit/ical';
    import { updateContactName } from 'davkit/vcard';
    const client = new DavClient({ baseUrl: 'https://synthetic.invalid/' });
    assert.equal(typeof client.query, 'function');
    assert.equal(new DavConflictError('PUT').status, 412);
    const card = 'BEGIN:VCARD\\r\\nVERSION:4.0\\r\\nFN:Old\\r\\nEND:VCARD\\r\\n';
    assert.ok(updateContactName(card, 'New').includes('FN:New'));
    const calendar = 'BEGIN:VCALENDAR\\r\\nVERSION:2.0\\r\\nBEGIN:VEVENT\\r\\nUID:synthetic\\r\\nSUMMARY:Old\\r\\nEND:VEVENT\\r\\nEND:VCALENDAR\\r\\n';
    assert.ok(updateEventSummary(calendar, { uid: 'synthetic' }, 'New').includes('SUMMARY:New'));
  `;
  run('node', ['--input-type=module', '--eval', runtimeCheck], consumer);
  run('npm', ['install', '--ignore-scripts', '--save-dev', '--registry=https://registry.npmjs.org',
    `typescript@${metadata.devDependencies.typescript}`, `@types/node@${metadata.devDependencies['@types/node']}`], consumer);
  writeFileSync(join(consumer, 'usage.ts'), `
    import { DavClient, DavConflictError } from 'davkit/dav';
    import type { DavResource } from 'davkit/dav';
    import { updateEventSummary } from 'davkit/ical';
    import { updateContactName } from 'davkit/vcard';
    async function edit(client: DavClient, resource: DavResource): Promise<string | null> {
      if (resource.etag === null) throw new Error('Missing ETag');
      const body: string = updateEventSummary(resource.data, { uid: 'synthetic' }, 'New');
      return client.update(resource.url, body, resource.etag, resource.contentType ?? 'text/calendar');
    }
    const name: string = updateContactName('', 'New');
    const conflict: number | null = new DavConflictError('PUT').status;
    void edit; void name; void conflict;
  `);
  run(join(consumer, 'node_modules', '.bin', 'tsc'), ['--noEmit', '--strict', '--target', 'ES2023',
    '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--types', 'node', 'usage.ts'], consumer);
  console.log(`Package smoke passed: ${files.length} files; three runtime exports and clean consumer types.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
