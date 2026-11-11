import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContact, parseContact, validateContact,
} from '../dist/vcard/index.js';

// 针对独立审阅 6 组阻塞的合成回归；每组都同时保留合法对照，避免只收紧一侧。
const crlf = lines => lines.join('\r\n') + '\r\n';
const card = (version, extra = []) => crlf([
  'BEGIN:VCARD', `VERSION:${version}`,
  ...(version === '3.0' ? ['N:虚构;名字;;;'] : []),
  'FN:虚构 显示名', ...extra, 'END:VCARD',
]);
const codes = result => result.issues.map(issue => issue.code);
const check = raw => {
  const result = validateContact(raw);
  assert.equal(result.valid, result.issues.length === 0);
  return result;
};
const only = (version, line) => check(card(version, [line]));
const expectInvalid = (version, line, code) => {
  const result = only(version, line);
  assert.equal(result.valid, false, `${version} ${line} 应被拒绝`);
  assert.deepEqual(codes(result), [code], `${version} ${line}`);
  return result;
};

test('1：4.0 默认 UID 必须是绝对 URI，显式 TEXT 仍是合法重置', () => {
  for (const line of ['UID:contacts/alice', 'UID:/relative', 'UID:alice']) {
    const result = expectInvalid('4.0', line, 'invalid-uri');
    assert.equal(result.issues[0].property, 'UID');
    assert.equal(result.issues[0].category, 'invalid');
  }
  assert.equal(only('4.0', 'UID:urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6').valid, true);
  assert.equal(only('4.0', 'UID;VALUE=text:contacts/alice').valid, true);
  // 3.0 的 UID 是文本值，不套用 4.0 的默认 URI 规则。
  assert.equal(only('3.0', 'UID:contacts/alice').valid, true);
  // buildContact 的 4.0 输出显式声明 VALUE=text，因此不受本次收紧影响。
  const built = buildContact({ name: '虚构 显示名', uid: 'fictional-uid-4' });
  assert.match(built, /UID;VALUE=text:fictional-uid-4/);
  assert.equal(check(built).valid, true);
});

test('2：4.0 PREF 范围与 TEL/RELATED 专属 TYPE 的跨属性限制', () => {
  for (const pref of ['0', '101', 'x', '1.5', '1,2']) {
    expectInvalid('4.0', `EMAIL;PREF=${pref}:a@example.invalid`, 'invalid-pref');
  }
  for (const pref of ['1', '100', '42']) {
    assert.equal(only('4.0', `EMAIL;PREF=${pref}:a@example.invalid`).valid, true, pref);
  }
  // 空参数值更早被属性头语法检查拦截，仍不是合规卡。
  expectInvalid('4.0', 'EMAIL;PREF=:a@example.invalid', 'property-syntax');
  // RFC 6350 §6.4.1：type-param-tel 只能用于 TEL；其他属性不得使用这些值。
  expectInvalid('4.0', 'EMAIL;TYPE=voice:a@example.invalid', 'invalid-type');
  expectInvalid('4.0', 'ADR;TYPE=cell:;;路;城;省;100000;国', 'invalid-type');
  expectInvalid('4.0', 'EMAIL;TYPE=agent:a@example.invalid', 'invalid-type');
  assert.equal(only('4.0', 'TEL;TYPE=voice:+1-555-0100').valid, true);
  assert.equal(only('4.0', 'TEL;TYPE=work,cell,pref:+1-555-0100').valid, true);
  assert.equal(only('4.0', 'EMAIL;TYPE=home:a@example.invalid').valid, true);
  // 合法扩展 TYPE 仍按扩展边界处理，不笼统拒绝 x-name。
  assert.equal(only('4.0', 'EMAIL;TYPE=x-synthetic:a@example.invalid').valid, true);
  assert.equal(only('4.0',
    'RELATED;TYPE=agent:urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6').valid, true);
  // 参数问题与其他属性的问题同时汇总。
  const both = check(card('4.0', ['EMAIL;PREF=0:a@example.invalid', 'REV:not-a-time']));
  assert.deepEqual(codes(both), ['invalid-pref', 'invalid-date']);
  assert.deepEqual(both.issues.map(issue => issue.property), ['EMAIL', 'REV']);
});

test('3：值类型矩阵按版本分别放行（RELATED/KEY/TEL/TZ/ptext）', () => {
  // 4.0 RELATED 允许 URI 或显式 TEXT（§6.6.6）。
  assert.equal(only('4.0', 'RELATED;VALUE=text:虚构 助手').valid, true);
  assert.equal(only('4.0', 'RELATED:urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6').valid, true);
  // 3.0 KEY 默认 binary、可重置为 text，没有 URI 形式（§3.7.2）。
  assert.equal(only('3.0', 'KEY;VALUE=text:public key').valid, true);
  assert.equal(only('3.0', 'KEY;ENCODING=b:ZmFrZQ==').valid, true);
  expectInvalid('3.0', 'KEY;VALUE=uri:https://example.invalid/key', 'value-type');
  // 4.0 KEY 是 URI 或 TEXT（§6.8.1）。
  assert.equal(only('4.0', 'KEY;VALUE=text:public key').valid, true);
  assert.equal(only('4.0', 'KEY:https://example.invalid/key').valid, true);
  // 3.0 TEL 只接受 phone-number 值（按 §4 的 text value 检查），不接受 URI 重设。
  expectInvalid('3.0', 'TEL;VALUE=uri:tel:+1-555-0100', 'value-type');
  expectInvalid('3.0', 'TEL;VALUE=text:+1-555-0100', 'value-type');
  assert.equal(only('3.0', 'TEL;TYPE=HOME:+1-555-0100').valid, true);
  // 3.0 TZ 默认 utc-offset、可重置为 text（§3.4.1）。
  assert.equal(only('3.0', 'TZ:-05:00').valid, true);
  assert.equal(only('3.0', 'TZ;VALUE=text:Asia/Shanghai').valid, true);
  expectInvalid('3.0', 'TZ:not-an-offset', 'invalid-value');
  expectInvalid('3.0', 'TZ:-5:00', 'invalid-value');
  // 4.0 utc-offset 用基本格式（§4.7）。
  assert.equal(only('4.0', 'TZ;VALUE=utc-offset:-0500').valid, true);
  expectInvalid('4.0', 'TZ;VALUE=utc-offset:-05:00', 'invalid-value');
  // 3.0 的 VALUE=ptext 是 text-param 的既有写法，按 TEXT 检查；4.0 无此类型。
  assert.equal(only('3.0', 'NOTE;VALUE=ptext:虚构 文本\\, 逗号').valid, true);
  expectInvalid('4.0', 'NOTE;VALUE=ptext:虚构 文本', 'value-type');
  // 3.0 GEO 是两个 float 值（§3.4.2）。
  assert.equal(only('3.0', 'GEO:37.386013;-122.082932').valid, true);
  assert.equal(only('3.0', 'GEO:+37.5;-122').valid, true);
  expectInvalid('3.0', 'GEO:37.386013', 'invalid-value');
  expectInvalid('3.0', 'GEO:37.3e1;-122', 'invalid-value');
});

test('4：4.0 拒绝旧式内联二进制，3.0 内联二进制按 BASE64 实际检查', () => {
  // 4.0 没有 ENCODING 参数，PHOTO/LOGO/SOUND 只有 URI 值。
  expectInvalid('4.0', 'PHOTO;ENCODING=b;TYPE=JPEG:ZmFrZQ==', 'encoding-parameter');
  expectInvalid('4.0', 'PHOTO;VALUE=binary:ZmFrZQ==', 'value-type');
  expectInvalid('4.0', 'SOUND;ENCODING=b:ZmFrZQ==', 'encoding-parameter');
  assert.equal(only('4.0', 'PHOTO:https://example.invalid/p.jpg').valid, true);
  assert.equal(only('4.0', 'PHOTO:data:image/jpeg;base64\\,ZmFrZQ==').valid, true);
  // 3.0 内联二进制合法写法通过，未被检查的“opaque”不再直接放行。
  assert.equal(only('3.0', 'PHOTO;ENCODING=b:ZmFrZQ==').valid, true);
  assert.equal(only('3.0', 'LOGO;ENCODING=b:ZmFrZQ==').valid, true);
  assert.equal(only('3.0', 'PHOTO;VALUE=binary;ENCODING=b:ZmFrZQ==').valid, true);
  assert.equal(only('3.0', 'PHOTO;VALUE=uri:https://example.invalid/p.jpg').valid, true);
  // 内联二进制缺 ENCODING=b 时不是合法形式（§2.4.1），默认 binary 也一样。
  expectInvalid('3.0', 'PHOTO;VALUE=binary:ZmFrZQ==', 'encoding-parameter');
  expectInvalid('3.0', 'PHOTO:ZmFrZQ==', 'encoding-parameter');
  // 字符集之外的 quantum 长度与填充结构（RFC 2045 §6.8）。
  for (const value of ['%%%', 'A', 'AB', 'AB=', 'A===', 'ZmFrZQ===']) {
    expectInvalid('3.0', `PHOTO;ENCODING=b:${value}`, 'invalid-binary');
  }
  // 3.0 只允许 ENCODING=b，BASE64 标签不是合法写法。
  expectInvalid('3.0', 'PHOTO;ENCODING=BASE64:ZmFrZQ==', 'encoding-parameter');
  // 4.0 卡片里的 2.1 旧编码同样不允许。
  expectInvalid('4.0', 'NOTE;ENCODING=QUOTED-PRINTABLE:=E4=BD=A0', 'encoding-parameter');
  // 诊断不回显二进制或旧编码内容。
  const result = only('3.0', 'PHOTO;ENCODING=b:%%%');
  assert.equal(JSON.stringify(result).includes('%%%'), false);
});

test('5：3.0 标准 AGENT 未实现的值语义报 unsupported，扩展仍放行', () => {
  const inline = only('3.0', 'AGENT:BEGIN:VCARD\\nFN:虚构 助手\\nEND:VCARD');
  assert.equal(inline.valid, false);
  assert.deepEqual(codes(inline), ['unsupported-value']);
  assert.equal(inline.issues[0].category, 'unsupported');
  assert.equal(inline.issues[0].property, 'AGENT');
  // 显式 URI 形式可以按 URI 实际检查。
  assert.equal(only('3.0', 'AGENT;VALUE=uri:https://example.invalid/a').valid, true);
  expectInvalid('3.0', 'AGENT;VALUE=uri:not a uri', 'invalid-uri');
  // 未知扩展属性仍按扩展边界处理，不因缺少 spec 而报错。
  assert.equal(only('3.0', 'X-SYNTHETIC:任意值').valid, true);
  assert.equal(only('4.0', 'X-SYNTHETIC;X-PARAM=任意值:任意内容 \\ 原样').valid, true);
});

test('6：4.0 KIND 是单值属性，重复必报且不遮蔽其他属性诊断', () => {
  const twice = check(card('4.0', ['KIND:individual', 'KIND:group', 'REV:not-a-time']));
  assert.deepEqual(codes(twice), ['duplicate-property', 'invalid-date']);
  assert.deepEqual(twice.issues[0], {
    code: 'duplicate-property', category: 'invalid',
    message: '该属性只允许出现一次', componentPath: [], property: 'KIND',
  });
  assert.equal(only('4.0', 'KIND:group').valid, true);
  assert.equal(only('4.0', 'KIND:x-synthetic').valid, true);
});

test('审阅修复不改变旧读取/编辑契约，也不改写原文', () => {
  const raw = card('4.0', ['UID:contacts/alice', 'EMAIL;PREF=0:a@example.invalid',
    'PHOTO;ENCODING=b:ZmFrZQ==', 'REV:not-a-time']);
  const result = check(raw);
  assert.equal(result.valid, false);
  assert.deepEqual(codes(result),
    ['invalid-uri', 'invalid-pref', 'encoding-parameter', 'invalid-date']);
  // 读取仍保留原文与全部属性。
  assert.equal(parseContact(raw).raw, raw);
  assert.equal(parseContact(raw).properties.length, 6);
});

// 闭合复核剩余三组：先写回归，修复前应当失败。
test('A：4.0 TYPE 只允许用于 §5.6 列出的属性，清单内外的语义不同', () => {
  // 不在 §5.6 清单中的已定义属性：问题在参数适用性，与 TYPE 取值无关。
  const notAllowed = [
    'SOURCE;TYPE=work:https://example.invalid/a',
    'KIND;TYPE=work:individual',
    'N;TYPE=work:虚构;名字;;;',
    'BDAY;TYPE=home:--0415',
    'ANNIVERSARY;TYPE=work:--0415',
    'GENDER;TYPE=home:M',
    'MEMBER;TYPE=work:urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    'PRODID;TYPE=work:-//Example//vCard 4.0//EN',
    'REV;TYPE=work:19951031T222710Z',
    'UID;TYPE=work:urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    'CLIENTPIDMAP;TYPE=work:1;urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    'XML;TYPE=work:合成标记',
  ];
  for (const line of notAllowed) {
    const result = only('4.0', line);
    assert.equal(result.valid, false, line);
    assert.deepEqual(codes(result), ['invalid-type'], line);
    assert.equal(result.issues[0].category, 'invalid', line);
    assert.equal(result.issues[0].property, line.split(/[;:]/)[0], line);
  }
  // 值为合法也不能让禁用参数变得合规；x-name 取值同样如此。
  expectInvalid('4.0', 'REV;TYPE=x-synthetic:19951031T222710Z', 'invalid-type');
  expectInvalid('4.0', 'UID;TYPE=x-synthetic;VALUE=text:合成', 'invalid-type');
  // §5.6 清单内的属性继续接受合法 TYPE，未知取值按扩展边界放行。
  for (const line of [
    'EMAIL;TYPE=home,pref:a@example.invalid',
    'TEL;TYPE=voice:+1-555-0100',
    'RELATED;TYPE=agent:urn:uuid:f81d4fae-7dec-11d0-a765-00a0c91e6bf6',
    'PHOTO;TYPE=work;MEDIATYPE=image/jpeg:https://example.invalid/p.jpg',
    'NOTE;TYPE=work:虚构备注',
    'FN;TYPE=x-synthetic:虚构 显示名',
  ]) {
    assert.equal(only('4.0', line).valid, true, line);
  }
  // 本文档未定义的扩展属性不受 §5.6 限制。
  assert.equal(only('4.0', 'X-SYNTHETIC;TYPE=work:任意值').valid, true);
  // 重复 REV、坏日期与参数适用性同时汇总。
  const both = check(crlf([
    'BEGIN:VCARD', 'VERSION:4.0', 'N:虚构;名字;;;', 'FN:虚构',
    'REV;TYPE=work:not-a-time', 'REV;TYPE=work:19951031T222710Z', 'END:VCARD',
  ]));
  assert.deepEqual(codes(both),
    ['duplicate-property', 'invalid-type', 'invalid-date', 'invalid-type']);
});

test('B：3.0 TEL 只允许默认 phone-number 与 VALUE=phone-number', () => {
  // tel-param 只有 TYPE；VALUE=text/uri 都不是该属性的合法声明。
  for (const line of [
    'TEL;VALUE=text:+1-555-0100',
    'TEL;VALUE=uri:tel:+1-555-0100',
    'TEL;VALUE=PHONE-NUMBER;VALUE=text:+1-555-0100',
  ]) {
    const result = only('3.0', line);
    // 第三个用例先被参数基数检查拦截，其余是 VALUE 类型不适配。
    assert.equal(result.valid, false, line);
    assert.equal(result.issues[0].category, 'invalid', line);
    assert.equal(result.issues[0].property, 'TEL', line);
  }
  // 默认 phone-number 与显式 PHONE-NUMBER 继续按 TEXT 检查。
  assert.equal(only('3.0', 'TEL:+1-555-0100').valid, true);
  assert.equal(only('3.0', 'TEL;VALUE=phone-number:+1-555-0100').valid, true);
  assert.equal(only('3.0', 'TEL;VALUE=PHONE-NUMBER:+1-555-0100').valid, true);
  assert.equal(only('3.0', 'TEL;TYPE=HOME,VOICE:+1 (555) 010-0100').valid, true);
  // 坏 TEXT 转义仍单独报告，不被类型检查吞掉。
  assert.deepEqual(codes(only('3.0', 'TEL:+1\\t555')), ['text-escape']);
});

test('C：3.0 binary 属性的 VALUE 与 ENCODING=b 必须一致且各自合法', () => {
  const cases = [
    // PHOTO/LOGO/SOUND：默认 binary，可声明 binary 或 uri；内联二进制必须声明 ENCODING=b。
    ['PHOTO:ZmFrZQ==', ['encoding-parameter']],
    ['PHOTO;VALUE=binary:ZmFrZQ==', ['encoding-parameter']],
    ['PHOTO;ENCODING=b:ZmFrZQ==', []],
    ['PHOTO;ENCODING=B:ZmFrZQ==', []],
    ['PHOTO;VALUE=binary;ENCODING=b:ZmFrZQ==', []],
    ['PHOTO;ENCODING=b;VALUE=binary:ZmFrZQ==', []],
    ['PHOTO;VALUE=uri:https://example.invalid/p.jpg', []],
    ['PHOTO;VALUE=uri;ENCODING=b:ZmFrZQ==', ['value-type']],
    ['PHOTO;VALUE=text:合成', ['value-type']],
    ['PHOTO;VALUE=text;ENCODING=b:ZmFrZQ==', ['value-type']],
    ['PHOTO;ENCODING=b:%%%', ['invalid-binary']],
    ['PHOTO:%%%', ['encoding-parameter']],
    ['LOGO;VALUE=binary;ENCODING=b:ZmFrZQ==', []],
    ['LOGO;VALUE=uri;ENCODING=b:ZmFrZQ==', ['value-type']],
    ['SOUND;VALUE=binary:ZmFrZQ==', ['encoding-parameter']],
    ['SOUND;VALUE=binary;ENCODING=b:ZmFrZQ==', []],
    ['SOUND;VALUE=text;ENCODING=b:ZmFrZQ==', ['value-type']],
    // KEY：默认 binary，可显式声明 text 或 binary（§2.4.1 + verified errata 1549），
    // 声明 binary 时同样必须带 ENCODING=b。
    ['KEY:ZmFrZQ==', ['encoding-parameter']],
    ['KEY;ENCODING=b:ZmFrZQ==', []],
    ['KEY;VALUE=text:public key', []],
    ['KEY;VALUE=binary:ZmFrZQ==', ['encoding-parameter']],
    ['KEY;VALUE=binary;ENCODING=b:ZmFrZQ==', []],
    ['KEY;ENCODING=b;VALUE=binary:ZmFrZQ==', []],
    ['KEY;VALUE=text;ENCODING=b:ZmFrZQ==', ['value-type']],
    ['KEY;VALUE=uri:https://example.invalid/key', ['value-type']],
    ['KEY;ENCODING=b:%%%', ['invalid-binary']],
    // 非 binary 属性带 ENCODING=b 一律不成立，不能靠参数顺序绕过。
    ['NOTE;ENCODING=b:ZmFrZQ==', ['value-type']],
    ['NOTE;ENCODING=b;VALUE=text:合成', ['value-type']],
    ['TITLE;ENCODING=b:合成', ['value-type']],
    ['EMAIL;ENCODING=b:ZmFrZQ==', ['value-type']],
    ['REV;ENCODING=b:19951031T222710Z', ['value-type']],
  ];
  for (const [line, expected] of cases) {
    const result = only('3.0', line);
    assert.deepEqual(codes(result), expected, line);
    assert.equal(result.valid, expected.length === 0, line);
  }
  // 4.0 侧同类冲突仍至少是 invalid，不会因为参数顺序变成合规。
  for (const line of ['PHOTO;VALUE=uri;ENCODING=b:ZmFrZQ==',
    'PHOTO;ENCODING=b;VALUE=uri:ZmFrZQ==']) {
    const result = only('4.0', line);
    assert.equal(result.valid, false, line);
    assert.equal(result.issues.every(issue => issue.category === 'invalid'), true, line);
  }
  // 诊断不回显二进制内容。
  assert.equal(JSON.stringify(only('3.0', 'KEY;VALUE=binary:%%%')).includes('%%%'), false);
});
