import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeText, parseDocument, parsePropertyLine } from '../dist/content/index.js';
import { applyEdits, propertyEdits } from '../dist/content/edit.js';

const lines = values => values.join('\r\n') + '\r\n';

test('batched property replacement, deletion and insertion preserve original offsets and nested content', () => {
  const raw = lines([
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:synthetic',
    'SUMMARY;LANGUAGE=zh:旧标', ' 题', 'DESCRIPTION:删除此属性',
    'X-OPAQUE;LABEL="A: B; C":a\\,b', '\tfolded',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:保留提醒', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ]);
  const document = parseDocument(raw, 'VCALENDAR');
  const component = document.root.children[0];
  const title = `SUMMARY;LANGUAGE=zh:${escapeText('新标题,换行\n第二行')}`;
  const updates = new Map([
    ['SUMMARY', [title]], ['DESCRIPTION', []],
    ['LOCATION', ['LOCATION:合成地点']], ['URL', ['URL:https://synthetic.invalid/']],
  ]);
  const result = applyEdits(raw, propertyEdits(document, component, updates));
  assert.equal(result, raw
    .replace('SUMMARY;LANGUAGE=zh:旧标\r\n 题', title)
    .replace('DESCRIPTION:删除此属性\r\n', '')
    .replace('END:VEVENT', 'LOCATION:合成地点\r\nURL:https://synthetic.invalid/\r\nEND:VEVENT'));
});

test('property groups are replaced together without altering neighboring grouped or folded properties', () => {
  const raw = lines([
    'BEGIN:VCARD', 'VERSION:4.0', 'FN:Synthetic',
    'item1.EMAIL;TYPE=work:first@example.invalid', 'item1.X-ABLABEL:工作',
    'item2.EMAIL;TYPE=home:second@example.invalid',
    'PHOTO;ENCODING=b:ZmFrZQ==', ' IHN5bnRoZXRpYw==', 'END:VCARD',
  ]);
  const document = parseDocument(raw, 'VCARD');
  const replacement = ['new1.EMAIL;TYPE=work:new@example.invalid', 'new2.EMAIL;TYPE=home:other@example.invalid'];
  const result = applyEdits(raw, propertyEdits(document, document.root, new Map([['EMAIL', replacement]])));
  assert.equal(result, raw
    .replace('item1.EMAIL;TYPE=work:first@example.invalid\r\n', replacement.join('\r\n') + '\r\n')
    .replace('item2.EMAIL;TYPE=home:second@example.invalid\r\n', ''));
  assert.equal(applyEdits(raw, propertyEdits(document, document.root, new Map())), raw);
});

test('new generic property input is one unfolded property, with quoted parameter lists preserved', () => {
  const property = parsePropertyLine('item1.EMAIL;TYPE=work,home;X-LABEL="a,b",c;X-CARETS=a^^b^n:one@example.invalid');
  assert.equal(property.name, 'EMAIL');
  assert.deepEqual(property.parameters.get('TYPE'), ['work', 'home']);
  assert.deepEqual(property.parameters.get('X-LABEL'), ['a,b', 'c']);
  assert.deepEqual(property.parameters.get('X-CARETS'), ['a^^b^n']);
  for (const input of ['FN:one\r\nEMAIL:two', 'FN:one\n two', 'BEGIN:VCARD', 'END:VEVENT']) {
    assert.throws(() => parsePropertyLine(input));
  }
});
