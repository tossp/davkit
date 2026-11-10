import test from 'node:test';
import assert from 'node:assert/strict';
import { parseContact, updateContact } from '../dist/vcard/index.js';

const card = (version = '4.0', lines = []) => ['BEGIN:VCARD', `VERSION:${version}`,
  'UID;VALUE=text:synthetic-id', 'FN:Synthetic', ...lines, 'END:VCARD', ''].join('\r\n');
const all = (raw, name) => parseContact(raw).properties.filter(property => property.name === name);
const unfold = raw => raw.replace(/\r?\n[ \t]/g, '');

for (const version of ['3.0', '4.0']) {
  test(`${version} first edits preserve grouped headers and every subsequent physical line`, () => {
    const firstLines = [
      'item1.email;TYPE=work,pref;X-LABEL="Office: Desk; Wing":old@', ' example.invalid',
      'item3.TEL;TYPE=work;X-OPAQUE="a,b":old-number',
      'item5.ORG;LANGUAGE=en;X-PARAM=a,b:Old;Unit',
      'item7.NOTE;CHARSET="UTF-8";VALUE=text;LANGUAGE=zh:old\\ntext',
    ];
    const later = ['item2.EMAIL;TYPE=home:later@', '\texample.invalid',
      'item4.TEL;VALUE=text:later\\,phone', 'item6.ORG:Later\\;Org;Other',
      'item8.NOTE;ENCODING=QUOTED-PRINTABLE:later=20opaque', ' folded',
      'PHOTO;ENCODING=b:ZmFrZQ==', '\tIHN5bnRoZXRpYw==', '', 'REV:20000101T000000Z'];
    const original = card(version, [...firstLines, ...later]);
    for (const raw of [original, original.replaceAll('\r\n', '\n').trimEnd()]) {
      const newline = raw.includes('\r\n') ? '\r\n' : '\n';
      const updated = updateContact(raw, { firstProperties: {
        email: 'new,semi;slash\\line\nend@example.invalid', tel: 'tel:+12025550100;ext=1\\,2',
        org: ['Company; literal,comma\\slash', 'Unit\nNext', ''], note: 'New;note,\\\r\nline',
      } });
      const expected = raw
        .replace(`old@${newline} example.invalid`, 'new\\,semi\\;slash\\\\line\\nend@example.invalid')
        .replace(':old-number', ':tel:+12025550100;ext=1\\,2')
        .replace(':Old;Unit', ':Company\\; literal\\,comma\\\\slash;Unit\\nNext;')
        .replace(':old\\ntext', ':New\\;note\\,\\\\\\nline');
      assert.equal(unfold(updated), unfold(expected));
      for (const line of later.filter(line => line && !/^[ \t]/.test(line))) {
        assert.ok(updated.includes(line));
      }
      assert.ok(updated.includes(later.join(newline)));
      assert.equal(all(updated, 'EMAIL')[0].value, 'new,semi;slash\\line\nend@example.invalid');
      assert.equal(all(updated, 'TEL')[0].value, 'tel:+12025550100;ext=1\\,2');
      assert.deepEqual(all(updated, 'ORG')[0].components, [['Company; literal,comma\\slash'], ['Unit\nNext'], ['']]);
      assert.equal(all(updated, 'NOTE')[0].value, 'New;note,\\\nline');
      for (const physical of updated.split(newline)) {
        assert.ok(Buffer.byteLength(physical) <= 75);
        assert.equal(Buffer.from(physical).toString(), physical);
      }
    }
  });

  test(`${version} null deletes only the first, empty TEXT/ORG values remain real rows`, () => {
    const raw = card(version, ['EMAIL:first', 'item.EMAIL:second', 'TEL:first', 'TEL:second',
      'ORG:First;Unit', 'ORG:Second;Unit', 'NOTE:first', 'NOTE:second']);
    const removed = updateContact(raw, { firstProperties: { email: null, tel: null, org: null, note: null } });
    assert.equal(removed, raw.replace('EMAIL:first\r\n', '').replace('TEL:first\r\n', '')
      .replace('ORG:First;Unit\r\n', '').replace('NOTE:first\r\n', ''));
    const empty = updateContact(raw, { firstProperties: { email: '', tel: '', org: [''], note: '' } });
    for (const name of ['EMAIL', 'TEL', 'ORG', 'NOTE']) {
      assert.equal(all(empty, name).length, 2);
      assert.equal(all(empty, name)[0].rawValue, '');
    }
    assert.deepEqual(all(empty, 'ORG')[0].components, [['']]);
    assert.equal(updateContact(removed, { firstProperties: { email: null } }),
      removed.replace('item.EMAIL:second\r\n', ''));
  });

  test(`${version} absent properties insert before END, null and undefined are no-ops`, () => {
    const raw = card(version).replaceAll('\r\n', '\n').trimEnd();
    assert.equal(updateContact(raw, { firstProperties: { email: null, org: undefined } }), raw);
    const updated = updateContact(raw, { name: 'Changed', firstProperties: {
      email: '', tel: 'tel:+12025550100;ext=1', org: ['Company', 'Unit;One'], note: 'a\nb',
    } });
    assert.equal(updated, raw.replace('FN:Synthetic', 'FN:Changed').replace('END:VCARD',
      'EMAIL:\nTEL:tel:+12025550100;ext=1\nORG:Company;Unit\\;One\nNOTE:a\\nb\nEND:VCARD'));
  });
}

test('TEL respects URI, 3.0 phone-number and explicit TEXT serialization without rewriting parameters', () => {
  const input = String.raw`tel:+12025550100;ext=1\,2`;
  for (const [version, declaration] of [['3.0', ''], ['4.0', ''], ['3.0', ';VALUE=phone-number'],
    ['3.0', ';VALUE=uri'], ['4.0', ';VALUE=uri'], ['3.0', ';VALUE=text'], ['4.0', ';VALUE=text']]) {
    const prefix = `item.TEL${declaration};TYPE=work;X-PARAM="a,b"`;
    const raw = card(version, [`${prefix}:old`, 'TEL:later']);
    const updated = updateContact(raw, { firstProperties: { tel: input } });
    const expected = declaration === ';VALUE=text' ? String.raw`tel:+12025550100\;ext=1\\\,2` : input;
    assert.equal(unfold(updated), unfold(raw.replace(`${prefix}:old`, `${prefix}:${expected}`)));
    assert.equal(all(updated, 'TEL')[0].value, input);
    if (declaration !== ';VALUE=text') {
      assert.throws(() => updateContact(raw, { firstProperties: { tel: 'one\nTEL:injected' } }));
    }
  }
  assert.throws(() => updateContact(card('4.0', ['TEL;VALUE=phone-number:old']),
    { firstProperties: { tel: input } }), /Unsupported/);
});

test('whole-group properties/removal still work, but conflict with any first edit on the same base name', () => {
  const raw = card('4.0', ['EMAIL:first', 'item.EMAIL:second', 'NOTE:old']);
  assert.deepEqual(all(updateContact(raw, { properties: ['EMAIL:whole'] }), 'EMAIL').map(p => p.value), ['whole']);
  assert.equal(all(updateContact(raw, { removeProperties: ['email'] }), 'EMAIL').length, 0);
  for (const [key, name, value] of [['email', 'EMAIL', 'new'], ['tel', 'TEL', 'new'],
    ['org', 'ORG', ['new']], ['note', 'NOTE', 'new']]) {
    for (const first of [value, null]) {
      for (const options of [{ properties: [`item.${name.toLowerCase()}:replacement`] },
        { removeProperties: [name.toLowerCase()] }]) {
        assert.throws(() => updateContact(raw, { ...options, firstProperties: { [key]: first } }), /conflict/i);
      }
    }
  }
  const updated = updateContact(raw, { firstProperties: { email: 'first-only' }, properties: ['NOTE:replacement'] });
  assert.deepEqual(all(updated, 'EMAIL').map(p => p.value), ['first-only', 'second']);
  assert.equal(all(updated, 'NOTE')[0].value, 'replacement');
  assert.ok(updateContact(raw, { firstProperties: { email: undefined }, removeProperties: ['email'] }));
});

test('encoded/unknown target declarations reject first edits, while later opaque rows stay untouched', () => {
  for (const version of ['3.0', '4.0']) {
    for (const [key, name, value] of [['email', 'EMAIL', 'new'], ['tel', 'TEL', 'new'],
      ['org', 'ORG', ['new']], ['note', 'NOTE', 'new']]) {
      for (const declaration of ['ENCODING=b', 'ENCODING=QUOTED-PRINTABLE', 'CHARSET=ISO-8859-1',
        'VALUE=x-unknown', ...(name === 'TEL' ? [] : ['VALUE=uri'])]) {
        const raw = card(version, [`item.${name};${declaration};X-LABEL="private":old`, `${name}:later`]);
        for (const input of [value, null]) {
          assert.throws(() => updateContact(raw, { firstProperties: { [key]: input } }), /Unsupported/);
        }
        assert.equal(updateContact(raw, {}), raw);
      }
    }
  }
});

test('invalid first inputs fail without coercion, leaking payloads or accepting ambiguous ORG strings', () => {
  const raw = card();
  for (const firstProperties of [{ email: 1 }, { tel: {} }, { note: [] }, { org: 'Company;Unit' },
    { org: [] }, { org: ['Company', null] }, { org: [['nested']] }, { EMAIL: 'typo' },
    { uid: 'protected' }, { note: 'PRIVATE-SYNTHETIC\u0000' }, { org: ['bad\ud800'] },
    { tel: 'bad\ud800' }, { email: 'bad\u007f' }]) {
    assert.throws(() => updateContact(raw, { firstProperties }), error => {
      assert.equal(error.message.includes('PRIVATE-SYNTHETIC'), false);
      return true;
    });
  }
});

test('first edits with identical logical lines preserve original physical folding byte-for-byte', () => {
  for (const version of ['3.0', '4.0']) {
    const original = card(version, ['item.email;TYPE=work;PREF=9;X-LABEL="old,',
      ' label":a@', '\texample.invalid', 'item.TEL;VALUE=text:one\\n', ' two',
      'item.ORG:Company\\;One;', '\tUnit', 'item.NOTE;LANGUAGE=en:a\\,', ' b',
      'EMAIL;PREF=1:later@example.invalid']);
    for (const raw of [original, original.replaceAll('\r\n', '\n').trimEnd()]) {
      assert.equal(updateContact(raw, { firstProperties: { email: 'a@example.invalid',
        tel: 'one\ntwo', org: ['Company;One', 'Unit'], note: 'a,b' } }), raw);
      const changed = updateContact(raw, { firstProperties: { email: 'new@example.invalid', note: 'a,b' } });
      assert.equal(all(changed, 'EMAIL')[0].value, 'new@example.invalid');
      const newline = raw.includes('\r\n') ? '\r\n' : '\n';
      assert.ok(changed.includes(`item.NOTE;LANGUAGE=en:a\\,${newline} b`));
      assert.ok(changed.includes('EMAIL;PREF=1:later@example.invalid'));
    }
  }
});

test('long TEXT and structured first values fold safely and cannot inject properties', () => {
  const text = '虚构🙂'.repeat(40) + ';,\\\r\nEND:VCARD\nBEGIN:VEVENT\rtail';
  const raw = updateContact(card(), { firstProperties: { email: text, org: [text, ''], note: text } });
  const normalized = text.replace(/\r\n|\r/g, '\n');
  assert.equal(all(raw, 'EMAIL')[0].value, normalized);
  assert.equal(all(raw, 'NOTE')[0].value, normalized);
  assert.deepEqual(all(raw, 'ORG')[0].components, [[normalized], ['']]);
  assert.equal(raw.split('\r\n').filter(line => line === 'END:VCARD').length, 1);
  assert.equal(raw.split('\r\n').filter(line => line === 'BEGIN:VEVENT').length, 0);
  for (const physical of raw.split('\r\n')) {
    assert.ok(Buffer.byteLength(physical) <= 75);
    assert.equal(Buffer.from(physical).toString(), physical);
  }
});
