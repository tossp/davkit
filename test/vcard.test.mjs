import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContact, parseContact, updateContact, updateContactName } from '../dist/vcard/index.js';

const crlf = lines => lines.join('\r\n') + '\r\n';
const card = (version = '4.0', extra = []) => crlf([
  'BEGIN:VCARD', `VERSION:${version}`, 'UID;VALUE=text:fictional-id',
  'item1.fn;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":旧显', ' 示姓名',
  'N:虚构;测试;附加;前缀;后缀',
  'item1.EMAIL;TYPE=work,pref:one@example.invalid',
  'item2.EMAIL;TYPE=home:two@example.invalid',
  'ORG:虚构\\;公司;研发;平台', 'ADR;TYPE=work:;;虚构路\\;一号;测试市;;;',
  'NICKNAME:小测,试验员', 'CATEGORIES:虚构,合成',
  'PHOTO;ENCODING=b;TYPE=JPEG:ZmFrZQ==', '\tIHN5bnRoZXRpYw==',
  'X-OPAQUE;LABEL="C:\\Users\\Example":opaque', ' folded', '',
  'NOTE:第一行\\n第二行\\;逗号\\,反斜线\\\\尾部', 'REV:20000101T000000Z',
  ...extra, 'END:VCARD',
]);
const all = (contact, name) => contact.properties.filter(property => property.name === name);
const one = (contact, name) => {
  const found = all(contact, name);
  assert.equal(found.length, 1, `expected one ${name}`);
  return found[0];
};

for (const version of ['3.0', '4.0']) {
  test(`parse ${version}: property inventory, multi-values, structure and binary stay intact`, () => {
    const raw = card(version);
    const parsed = parseContact(raw);
    assert.equal(parsed.version, version);
    assert.equal(parsed.raw, raw);
    assert.equal(parsed.uid, 'fictional-id');
    assert.equal(parsed.name, '旧显示姓名');
    assert.equal(parsed.properties.length, 14);
    assert.deepEqual(parsed.properties.map(property => property.name), [
      'VERSION', 'UID', 'FN', 'N', 'EMAIL', 'EMAIL', 'ORG', 'ADR', 'NICKNAME',
      'CATEGORIES', 'PHOTO', 'X-OPAQUE', 'NOTE', 'REV',
    ]);
    const fn = one(parsed, 'FN');
    assert.equal(fn.group, 'item1');
    assert.equal(fn.value, '旧显示姓名');
    assert.deepEqual([...fn.parameters], [['LANGUAGE', ['zh']], ['X-LABEL', ['Office: Desk; Wing']]]);
    assert.deepEqual(all(parsed, 'EMAIL').map(property => [property.group, property.value]), [
      ['item1', 'one@example.invalid'], ['item2', 'two@example.invalid'],
    ]);
    assert.deepEqual(all(parsed, 'EMAIL')[0].parameters.get('TYPE'), ['work', 'pref']);
    for (const [name, rawValue] of [
      ['N', '虚构;测试;附加;前缀;后缀'], ['ORG', '虚构\\;公司;研发;平台'],
      ['ADR', ';;虚构路\\;一号;测试市;;;'], ['NICKNAME', '小测,试验员'], ['CATEGORIES', '虚构,合成'],
    ]) {
      assert.equal(one(parsed, name).rawValue, rawValue);
      assert.equal(Object.hasOwn(one(parsed, name), 'value'), false, name);
    }
    assert.equal(one(parsed, 'PHOTO').rawValue, 'ZmFrZQ==IHN5bnRoZXRpYw==');
    assert.equal(Object.hasOwn(one(parsed, 'PHOTO'), 'value'), false);
    assert.equal(one(parsed, 'X-OPAQUE').rawValue, 'opaquefolded');
    assert.equal(one(parsed, 'X-OPAQUE').parameters.get('LABEL')[0], 'C:\\Users\\Example');
    assert.equal(one(parsed, 'NOTE').value, '第一行\n第二行;逗号,反斜线\\尾部');
  });

  test(`build/edit ${version}: groups round-trip, identity is stable and REV is explicit`, () => {
    const built = buildContact({
      version, uid: 'fixed\\id;with,marks', name: '初始虚构姓名',
      properties: ['N:虚构;初始;;;', 'EMAIL:a@example.invalid', 'EMAIL:b@example.invalid',
        'ORG:公司;部门', 'REV:20000101T000000Z'],
    });
    const parsed = parseContact(built);
    assert.equal(parsed.version, version);
    assert.equal(parsed.uid, 'fixed\\id;with,marks');
    assert.equal(parsed.name, '初始虚构姓名');
    assert.deepEqual(all(parsed, 'EMAIL').map(property => property.value), ['a@example.invalid', 'b@example.invalid']);
    assert.equal(one(parsed, 'ORG').rawValue, '公司;部门');
    const updated = updateContact(built, {
      name: '新的虚构姓名',
      properties: ['first.EMAIL;TYPE=work:new1@example.invalid', 'second.email:new2@example.invalid',
        'TEL;VALUE=uri:tel:+12025550101', 'X-NEW;VALUE=text:new\\;value'],
      removeProperties: ['org'],
    });
    const result = parseContact(updated);
    assert.equal(result.uid, parsed.uid);
    assert.equal(result.name, '新的虚构姓名');
    assert.deepEqual(all(result, 'EMAIL').map(property => [property.group, property.value]), [
      ['first', 'new1@example.invalid'], ['second', 'new2@example.invalid'],
    ]);
    assert.equal(all(result, 'ORG').length, 0);
    assert.equal(one(result, 'N').rawValue, '虚构;初始;;;');
    assert.equal(one(result, 'X-NEW').value, 'new;value');
    assert.equal(one(result, 'TEL').value, 'tel:+12025550101');
    assert.equal(one(result, 'REV').rawValue, '20000101T000000Z');
    const rev = updateContact(updated, { properties: ['REV:20261101T000000Z'] });
    assert.equal(one(parseContact(rev), 'REV').rawValue, '20261101T000000Z');
    assert.equal(all(parseContact(updateContact(rev, { removeProperties: ['REV'] })), 'REV').length, 0);
  });

  test(`edit ${version}: only changed physical lines differ, including LF/no-final-newline`, () => {
    for (const raw of [card(version), card(version).replaceAll('\r\n', '\n').trimEnd()]) {
      const newline = raw.includes('\r\n') ? '\r\n' : '\n';
      const old = `item1.fn;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":旧显${newline} 示姓名`;
      const replacement = 'item1.fn;LANGUAGE=zh;X-LABEL="Office: Desk; Wing":新姓名';
      assert.equal(updateContact(raw, { name: '新姓名' }), raw.replace(old, replacement));
      assert.equal(updateContact(raw, {}), raw);
      assert.equal(updateContact(raw, { removeProperties: ['X-ABSENT'] }), raw);
      const edited = updateContact(raw, { properties: ['EMAIL:replacement@example.invalid'] });
      const expected = raw.replace('item1.EMAIL;TYPE=work,pref:one@example.invalid', 'EMAIL:replacement@example.invalid')
        .replace(`item2.EMAIL;TYPE=home:two@example.invalid${newline}`, '');
      assert.equal(edited, expected);
    }
  });
}

test('parameters: quoted/bare lists, repeats, separators and literal backslashes', () => {
  const cases = [
    ['"work",home', ['work', 'home']], ['work,"home"', ['work', 'home']],
    ['"work,home",other', ['work,home', 'other']],
    ['"Office: Desk; Wing, A",home', ['Office: Desk; Wing, A', 'home']],
    ['"C:\\Users\\Example"', ['C:\\Users\\Example']],
    ['folder\\next', ['folder\\next']], ['"folder\\",home', ['folder\\', 'home']],
    ['"a=b=c"', ['a=b=c']], ['a=b=c', ['a=b=c']],
    ['"a\\nb\\N\\t\\x41"', ['a\\nb\\N\\t\\x41']],
    ['work\\,home', ['work\\', 'home']], ['"work\\,home"', ['work\\,home']],
    ['"",work,""', ['', 'work', '']], ["'work,home'", ["'work", "home'"]],
  ];
  for (const version of ['3.0', '4.0']) {
    for (const [header, expected] of cases) {
      const raw = card(version, [`item2.X-PARAM;x-label=${header};X-LABEL=last:payload`]);
      const property = one(parseContact(raw), 'X-PARAM');
      assert.equal(property.group, 'item2');
      assert.deepEqual(property.parameters.get('X-LABEL'), [...expected, 'last']);
      assert.equal(updateContact(raw, { name: '新姓名' }).includes(`x-label=${header};X-LABEL=last:payload`), true);
    }
    const raw = card(version, ['X-PARAM;X-LABEL="say ^\'hello^\'",one^ntwo,^^n,^x,^N,^^\':payload']);
    assert.deepEqual(one(parseContact(raw), 'X-PARAM').parameters.get('X-LABEL'), version === '4.0'
      ? ['say "hello"', 'one\ntwo', '^n', '^x', '^N', "^'"]
      : ["say ^'hello^'", 'one^ntwo', '^^n', '^x', '^N', "^^'"]);
  }
});

test('TEXT/URI defaults and VALUE overrides do not unescape URI backslashes or percent encoding', () => {
  const uri = 'https://example.invalid/a\\,b\\;c\\n?x=%2C%3B%5C';
  for (const version of ['3.0', '4.0']) {
    const raw = card(version, [
      `URL:${uri}`, `PHOTO;VALUE=uri:${uri}`, `TEL;VALUE=uri:tel:+12025550101;ext=1\\,2`,
      'TEL;VALUE=text:literal\\,comma\\;semi\\nline', 'X-TEXT;VALUE=text:a\\,b\\;c\\Nnext',
      'GEO:1.5;2.5', 'TZ:+0100',
    ]);
    const parsed = parseContact(raw);
    assert.equal(one(parsed, 'URL').value, uri);
    assert.equal(all(parsed, 'PHOTO')[1].value, uri);
    assert.deepEqual(all(parsed, 'TEL').map(property => property.value), [
      'tel:+12025550101;ext=1\\,2', 'literal,comma;semi\nline',
    ]);
    assert.equal(one(parsed, 'X-TEXT').value, 'a,b;c\nnext');
    assert.equal(Object.hasOwn(one(parsed, 'GEO'), 'value'), version === '4.0');
    assert.equal(Object.hasOwn(one(parsed, 'TZ'), 'value'), version === '4.0');
    const plain = parseContact(card(version).replace('UID;VALUE=text:fictional-id', 'UID:opaque\\,id'));
    assert.equal(plain.uid, version === '3.0' ? 'opaque,id' : 'opaque\\,id');
  }
  const raw = card().replace('UID;VALUE=text:fictional-id', `UID:${uri}`);
  assert.equal(parseContact(updateContact(raw, { name: '新姓名' })).uid, uri);
});

test('first-FN edits keep later 4.0 FN bytes, while generic FN replaces the group', () => {
  const raw = card('4.0', ['other.FN;LANGUAGE=en:Other Name']);
  const updated = updateContact(raw, { name: '新姓名' });
  assert.ok(updated.includes('other.FN;LANGUAGE=en:Other Name\r\n'));
  assert.deepEqual(all(parseContact(updated), 'FN').map(property => property.value), ['新姓名', 'Other Name']);
  const replaced = updateContact(raw, { properties: ['new.FN;LANGUAGE=zh:第一名', 'FN;LANGUAGE=en:Second Name'] });
  assert.deepEqual(all(parseContact(replaced), 'FN').map(property => property.value), ['第一名', 'Second Name']);
  assert.throws(() => updateContactName(raw, 'new'), /exactly one FN/);
  assert.throws(() => parseContact(card('3.0', ['FN:second'])), /exactly one FN/);
});

test('build validates version before interpolation, rejecting injection and nonliteral values', () => {
  for (const version of [
    '4.0\r\nFN:injected', '4.0\nFN:injected', '4.0\rUID:injected',
    '', '2.1', '4.0 ', ' 3.0', null, false, 4, new String('4.0'),
    { toString() { throw new Error('version must not be coerced'); } },
  ]) {
    assert.throws(() => buildContact({ name: 'intended name', uid: 'intended-id', version }),
      /Only vCard 3\.0 and 4\.0 are supported/);
  }
  for (const version of ['3.0', '4.0']) {
    const parsed = parseContact(buildContact({ name: 'intended name', uid: 'intended-id', version }));
    assert.equal(parsed.version, version);
    assert.equal(parsed.name, 'intended name');
    assert.equal(parsed.uid, 'intended-id');
    assert.equal(all(parsed, 'VERSION').length, 1);
    assert.equal(all(parsed, 'FN').length, 1);
    assert.equal(all(parsed, 'UID').length, 1);
  }
});

test('new cards generate UUID TEXT identities, default to 4.0 and never generate REV or N', () => {
  const built = Array.from({ length: 10 }, () => parseContact(buildContact({ name: '虚构联系人' })));
  assert.equal(new Set(built.map(contact => contact.uid)).size, built.length);
  for (const contact of built) {
    assert.equal(contact.version, '4.0');
    assert.match(contact.uid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(one(contact, 'UID').parameters.get('VALUE'), ['text']);
    assert.equal(all(contact, 'REV').length, 0);
    assert.equal(all(contact, 'N').length, 0);
  }
  const withoutUID = card().replace('UID;VALUE=text:fictional-id\r\n', '');
  assert.equal(Object.hasOwn(parseContact(withoutUID), 'uid'), false);
  assert.equal(Object.hasOwn(parseContact(updateContact(withoutUID, { name: '姓名' })), 'uid'), false);
});

test('long Unicode names, punctuation and attempted line injection round-trip without byte-splitting', () => {
  const name = '虚构🙂联系人'.repeat(30) + '\\n;comma,\r\nEND:VCARD\nBEGIN:VEVENT\rtail\\;';
  const expected = name.replace(/\r\n|\r/g, '\n');
  for (const version of ['3.0', '4.0']) {
    const built = buildContact({ name, version });
    const updated = updateContact(card(version), { name });
    for (const raw of [built, updated]) {
      assert.equal(parseContact(raw).name, expected);
      for (const line of raw.split('\r\n')) {
        assert.ok(Buffer.byteLength(line) <= 75);
        assert.equal(Buffer.from(line).toString(), line);
      }
      assert.equal(raw.split('\r\n').filter(line => line === 'BEGIN:VCARD').length, 1);
      assert.equal(raw.split('\r\n').filter(line => line === 'END:VCARD').length, 1);
      assert.equal(raw.split('\r\n').filter(line => line === 'BEGIN:VEVENT').length, 0);
    }
  }
});

test('existing unsupported legacy non-identity values stay opaque and byte-preserved', () => {
  for (const version of ['3.0', '4.0']) {
    for (const name of ['NOTE', 'N', 'X-UNKNOWN']) {
      for (const declaration of ['ENCODING=QUOTED-PRINTABLE', 'CHARSET=ISO-8859-1']) {
        const physical = `item9.${name};${declaration};X-LABEL="old,opaque":Old=20\\;value\r\n\t;tail`;
        const lines = ['BEGIN:VCARD', `VERSION:${version}`, 'UID:fictional-id',
          'FN;LANGUAGE=zh:旧姓名', physical, 'X-OTHER:untouched', 'END:VCARD'];
        for (const newline of ['\r\n', '\n']) {
          const raw = lines.join('\r\n').replaceAll('\r\n', newline);
          const parsed = parseContact(raw);
          const property = one(parsed, name);
          assert.equal(parsed.raw, raw);
          assert.equal(parsed.name, '旧姓名');
          assert.equal(property.group, 'item9');
          assert.equal(property.rawValue, 'Old=20\\;value;tail');
          assert.deepEqual(property.parameters.get(declaration.split('=')[0]), [declaration.split('=')[1]]);
          assert.deepEqual(property.parameters.get('X-LABEL'), ['old,opaque']);
          assert.equal(Object.hasOwn(property, 'value'), false);
          assert.equal(updateContact(raw, {}), raw);
          assert.equal(updateContact(raw, { name: '新姓名' }), raw.replace('FN;LANGUAGE=zh:旧姓名', 'FN;LANGUAGE=zh:新姓名'));
          const removed = updateContact(raw, { removeProperties: [name] });
          assert.equal(removed, raw.replace(physical.replaceAll('\r\n', newline) + newline, ''));
          assert.equal(all(parseContact(removed), name).length, 0);
          const replacement = `${name};CHARSET=UTF-8;VALUE=text:新的\\;值`;
          const replaced = updateContact(raw, { properties: [replacement] });
          assert.equal(replaced, raw.replace(physical.replaceAll('\r\n', newline), replacement));
          const result = one(parseContact(replaced), name);
          assert.equal(result.rawValue, '新的\\;值');
          assert.equal(result.value, name === 'N' ? undefined : '新的;值');
        }
      }
    }
  }
});

test('new unsupported legacy properties are rejected at build and update input boundaries', () => {
  for (const name of ['NOTE', 'N', 'X-UNKNOWN']) {
    for (const declaration of ['ENCODING=QUOTED-PRINTABLE', 'CHARSET=ISO-8859-1']) {
      const property = `${name};${declaration}:Old=20value`;
      assert.throws(() => buildContact({ name: '姓名', properties: [property] }), /Unsupported legacy.*property input/);
      assert.throws(() => updateContact(card(), { properties: [property] }), /Unsupported legacy.*property input/);
    }
  }
});

test('identity encodings still fail clearly; UTF-8 text and base64 opaque data remain supported', () => {
  for (const version of ['3.0', '4.0']) {
    for (const name of ['FN', 'UID']) {
      for (const declaration of ['ENCODING=QUOTED-PRINTABLE', 'CHARSET=ISO-8859-1', 'ENCODING=b']) {
        const raw = crlf(['BEGIN:VCARD', `VERSION:${version}`,
          name === 'FN' ? 'UID:fictional-id' : 'FN:姓名', `${name};${declaration}:encoded`, 'END:VCARD']);
        assert.throws(() => parseContact(raw), /Unsupported|UID must have a TEXT or URI/);
        assert.throws(() => updateContact(raw, { name: '新姓名' }), /Unsupported|UID must have a TEXT or URI/);
      }
    }
  }
  const raw = card('3.0').replace('NOTE:', 'NOTE;CHARSET="UTF-8";VALUE=TEXT:');
  assert.equal(one(parseContact(raw), 'NOTE').value, '第一行\n第二行;逗号,反斜线\\尾部');
  assert.ok(updateContact(raw, { name: '新姓名' }).includes('PHOTO;ENCODING=b;TYPE=JPEG:ZmFrZQ==\r\n\tIHN5bnRoZXRpYw=='));
});

test('reject unsafe fragments, malformed quotes, protected fields and conflicting edits', () => {
  const fragments = [
    '', 'bad-line', 'NOTE:a\nFN:b', 'NOTE:a\r\n folded', 'END:VCARD', 'BEGIN:VCARD',
    'VERSION:3.0', 'item.UID:override', 'FN;VALUE=uri:https://example.invalid',
    'NOTE;X-PARAM=:value', 'NOTE;X-PARAM=,work:value', 'NOTE;X-PARAM=work,:value',
    'NOTE;X-PARAM=work,,home:value', 'NOTE;X-PARAM="work"home:value',
    'NOTE;X-PARAM=wo"rk:value', 'NOTE;X-PARAM="work""home":value',
    'NOTE;X-PARAM="work"=home:value', 'NOTE;X-PARAM="work"\\,home:value',
    'NOTE;X-PARAM="work\\"home":value', 'BAD_KEY:value', 'item.BAD_KEY:value',
    'NOTE:bad\u0000value', 'NOTE:bad\u007fvalue', 'NOTE:bad\ud800value',
  ];
  for (const fragment of fragments) {
    assert.throws(() => updateContact(card(), { properties: [fragment] }), undefined, fragment);
    assert.throws(() => buildContact({ name: '姓名', properties: [fragment] }), undefined, fragment);
  }
  for (const remove of ['UID', 'version', 'BEGIN', 'end', 'item.EMAIL', 'EMAIL;TYPE=work', 'FN']) {
    assert.throws(() => updateContact(card(), { removeProperties: [remove] }), undefined, remove);
  }
  for (const options of [
    { name: 'new', properties: ['FN:generic'] }, { name: 'new', removeProperties: ['FN'] },
    { properties: ['EMAIL:new@example.invalid'], removeProperties: ['email'] },
    { name: '' }, { name: '  ' }, { name: 'bad\u0000' }, { name: 'bad\ud800' },
  ]) assert.throws(() => updateContact(card(), options));
  for (const options of [{ name: '' }, { name: ' ' }, { name: 'x', uid: '' }, { name: 'x', version: '2.1' }]) {
    assert.throws(() => buildContact(options));
  }
});

test('folded parameter headers remain untouched and repeated removal is idempotent', () => {
  for (const version of ['3.0', '4.0']) {
    const folded = 'item2.X-FOLDED;LABEL="C:\\Users\\\r\n\tExample";X-PARAM="work,\r\n home",other:payload';
    const raw = card(version, [folded, 'TEL:literal\\,comma']);
    const parsed = parseContact(raw);
    assert.deepEqual(one(parsed, 'X-FOLDED').parameters.get('X-PARAM'), ['work,home', 'other']);
    assert.equal(one(parsed, 'X-FOLDED').parameters.get('LABEL')[0], 'C:\\Users\\Example');
    assert.equal(one(parsed, 'TEL').value, 'literal\\,comma');
    assert.ok(updateContact(raw, { name: '新姓名' }).includes(folded));
    const removed = updateContact(raw, { removeProperties: ['email', 'EMAIL'] });
    assert.equal(all(parseContact(removed), 'EMAIL').length, 0);
    assert.ok(removed.includes(folded));
  }
});

test('interleaved generic input keeps order within each base-name group and folds long TEXT', () => {
  const note = '虚构中文🙂'.repeat(40);
  const updated = updateContact(card(), { properties: [
    'first.EMAIL:new1@example.invalid', `NOTE:${note}`, 'second.EMAIL:new2@example.invalid',
  ] });
  assert.deepEqual(all(parseContact(updated), 'EMAIL').map(property => property.group), ['first', 'second']);
  assert.equal(one(parseContact(updated), 'NOTE').value, note);
  for (const physical of updated.split('\r\n')) assert.ok(Buffer.byteLength(physical) <= 75);
});

test('validation errors never echo property payload or malformed private headers', () => {
  const marker = 'PRIVATE-SYNTHETIC-CARD-42';
  for (const fragment of [`NOTE;X-PARAM="${marker}"trailing:payload`, `NOTE:${marker}\u0000`]) {
    assert.throws(() => updateContact(card(), { properties: [fragment] }), error => {
      assert.equal(error.message.includes(marker), false);
      return true;
    });
  }
});

test('resource structure and UID/FN constraints are checked without claiming full RFC validation', () => {
  const invalid = [
    '', card() + card(), card().replace('VERSION:4.0', 'VERSION:2.1'),
    card().replace('VERSION:4.0', 'VERSION:4.0\r\nVERSION:3.0'),
    card().replace('VERSION:4.0', 'item.VERSION:4.0'),
    card().replace('UID;VALUE=text:fictional-id', 'UID:one\r\nUID:two'),
    card().replace('UID;VALUE=text:fictional-id', 'UID;VALUE=binary:AAAA'),
    card().replace('UID;VALUE=text:fictional-id', 'UID:'),
    card().replace('旧显\r\n 示姓名', ' '),
    card().replace('END:VCARD', 'END:VEVENT'), card().replace('END:VCARD', ''),
    card('4.0', ['BEGIN:VCARD', 'VERSION:4.0', 'FN:nested', 'END:VCARD']),
    card('4.0', ['FN:']), card('4.0', ['X-TEST;VALUE=text;VALUE=uri:ambiguous']),
  ];
  for (const raw of invalid) {
    assert.throws(() => parseContact(raw));
    assert.throws(() => updateContact(raw, {}));
  }
  // Old editor deliberately still permits empty names and cards without UID.
  const old = crlf(['BEGIN:VCARD', 'VERSION:4.0', 'FN:old', 'END:VCARD']);
  assert.equal(updateContactName(old, ''), old.replace('FN:old', 'FN:'));
});
