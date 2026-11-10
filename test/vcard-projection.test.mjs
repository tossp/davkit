import test from 'node:test';
import assert from 'node:assert/strict';
import { parseContact, updateContact } from '../dist/vcard/index.js';

const card = (version, lines) => ['BEGIN:VCARD', `VERSION:${version}`, 'FN:Synthetic',
  ...lines, 'END:VCARD', ''].join('\r\n');
const one = (raw, name) => parseContact(raw).properties.find(property => property.name === name);

for (const version of ['3.0', '4.0']) {
  test(`${version} structured projections split before decoding, retaining lists and empty boundaries`, () => {
    const name = String.raw`Family\;part,Other\,family;Given\\,Second;Middle\nName;;`;
    const address = String.raw`;Suite\;1;Street\, One,Street Two;City\\;Region;Zip;Country\NLine;`;
    const org = String.raw`Company\, Inc.;Unit\;One;Back\\slash;Line\nTwo;;`;
    const raw = card(version, [`item1.N;LANGUAGE=en:${name}`, `ADR;VALUE=text:${address}`, `ORG:${org}`]);
    assert.deepEqual(one(raw, 'N').components, [
      ['Family;part', 'Other,family'], ['Given\\', 'Second'], ['Middle\nName'], [''], [''],
    ]);
    assert.deepEqual(one(raw, 'ADR').components, [
      [''], ['Suite;1'], ['Street, One', 'Street Two'], ['City\\'], ['Region'], ['Zip'], ['Country\nLine'], [''],
    ]);
    assert.deepEqual(one(raw, 'ORG').components, [
      ['Company, Inc.'], ['Unit;One'], ['Back\\slash'], ['Line\nTwo'], [''], [''],
    ]);
    assert.equal(one(raw, 'N').group, 'item1');
    assert.deepEqual(one(raw, 'N').parameters.get('LANGUAGE'), ['en']);
    for (const [property, value] of [['N', name], ['ADR', address], ['ORG', org]]) {
      assert.equal(one(raw, property).rawValue, value);
      assert.equal(Object.hasOwn(one(raw, property), 'value'), false);
      assert.equal(Object.hasOwn(one(raw, property), 'items'), false);
    }
    assert.equal(parseContact(raw).raw, raw);
    assert.equal(updateContact(raw, {}), raw);
  });

  test(`${version} list projections preserve escaped delimiters, literal backslashes and empty items`, () => {
    const value = String.raw`,Comma\,name,Semi\;name,Back\\,Line\nNext,Upper\NNext,`;
    const raw = card(version, [`NICKNAME:${value}`, `CATEGORIES;VALUE=TEXT:${value}`]);
    const expected = ['', 'Comma,name', 'Semi;name', 'Back\\', 'Line\nNext', 'Upper\nNext', ''];
    for (const name of ['NICKNAME', 'CATEGORIES']) {
      assert.deepEqual(one(raw, name).items, expected);
      assert.equal(one(raw, name).rawValue, value);
      assert.equal(Object.hasOwn(one(raw, name), 'value'), false);
      assert.equal(Object.hasOwn(one(raw, name), 'components'), false);
    }
  });

  test(`${version} unsupported encoding or VALUE never masquerades as decoded boundaries`, () => {
    for (const name of ['N', 'ADR', 'ORG', 'NICKNAME', 'CATEGORIES']) {
      for (const parameter of ['ENCODING=QUOTED-PRINTABLE', 'ENCODING=b',
        'CHARSET=ISO-8859-1', 'VALUE=uri', 'VALUE=x-unknown']) {
        const raw = card(version, [`${name};${parameter}:a\\,b;c,d`]);
        const property = one(raw, name);
        assert.equal(property.rawValue, String.raw`a\,b;c,d`);
        for (const key of ['value', 'components', 'items']) assert.equal(Object.hasOwn(property, key), false);
        assert.equal(updateContact(raw, { name: 'Changed' }), raw.replace('FN:Synthetic', 'FN:Changed'));
      }
      const utf8 = one(card(version, [`${name};CHARSET="UTF-8";VALUE=text:a\\,b`]), name);
      assert.deepEqual(name === 'NICKNAME' || name === 'CATEGORIES' ? utf8.items : utf8.components,
        name === 'NICKNAME' || name === 'CATEGORIES' ? ['a,b'] : [['a,b']]);
    }
  });
}

test('invalid structured/list escapes stay opaque without changing legacy scalar decoding', () => {
  for (const version of ['3.0', '4.0']) {
    for (const value of [String.raw`bad\q;next,item`, 'trailing\\', String.raw`bad\\\q`, String.raw`bad\:tail`]) {
      for (const name of ['N', 'ADR', 'ORG', 'NICKNAME', 'CATEGORIES']) {
        const raw = card(version, [`item.${name};VALUE=text:${value}`]);
        const property = one(raw, name);
        assert.equal(property.rawValue, value);
        for (const key of ['components', 'items', 'value']) assert.equal(Object.hasOwn(property, key), false);
        assert.equal(updateContact(raw, { name: 'Changed' }), raw.replace('FN:Synthetic', 'FN:Changed'));
      }
      assert.equal(one(card(version, [`NOTE:${value}`]), 'NOTE').value,
        value.replace(/\\([\\,;nN])/g, (_, escaped) => /[nN]/.test(escaped) ? '\n' : escaped));
    }
    for (const value of [String.raw`literal\\q`, String.raw`trailing\\`]) {
      const decoded = value.replaceAll('\\\\', '\\');
      assert.deepEqual(one(card(version, [`N:${value}`]), 'N').components, [[decoded]]);
      assert.deepEqual(one(card(version, [`NICKNAME:${value}`]), 'NICKNAME').items, [decoded]);
    }
  }
});

test('repeated properties, folded values and escape parity retain independent boundaries', () => {
  const raw = card('4.0', ['N:a\\\\;b;;;', 'other.N:a\\\\\\;b;;;;',
    'NICKNAME:a\\,', ' b,c', 'CATEGORIES:', 'ORG:Company, literal comma;Unit']);
  const parsed = parseContact(raw);
  const names = parsed.properties.filter(property => property.name === 'N');
  assert.deepEqual(names.map(property => property.components), [
    [['a\\'], ['b'], [''], [''], ['']], [['a\\;b'], [''], [''], [''], ['']],
  ]);
  assert.deepEqual(one(raw, 'NICKNAME').items, ['a,b', 'c']);
  assert.deepEqual(one(raw, 'CATEGORIES').items, ['']);
  // ORG components are scalars, unlike the component-internal lists of N/ADR.
  assert.deepEqual(one(raw, 'ORG').components, [['Company, literal comma'], ['Unit']]);
});

test('incremental projections leave scalar TEXT and 3/4 phone/URI value semantics intact', () => {
  const value = String.raw`tel:+12025550100;ext=1\,2\n`;
  for (const version of ['3.0', '4.0']) {
    const raw = card(version, [`TEL:${value}`, `URL:https://example.invalid/${value}`,
      'NOTE:a\\,b\\;c\\nnext', 'GENDER:M;Label', 'CLIENTPIDMAP:1;urn:uuid:synthetic']);
    assert.equal(one(raw, 'TEL').value, value);
    assert.equal(one(raw, 'URL').value, `https://example.invalid/${value}`);
    assert.equal(one(raw, 'NOTE').value, 'a,b;c\nnext');
    for (const name of ['TEL', 'URL', 'NOTE', 'GENDER', 'CLIENTPIDMAP']) {
      assert.equal(Object.hasOwn(one(raw, name), 'components'), false);
      assert.equal(Object.hasOwn(one(raw, name), 'items'), false);
    }
  }
});
