import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContact, parseContact, updateContact, updateContactName, validateContact,
} from '../dist/vcard/index.js';

const crlf = lines => lines.join('\r\n') + '\r\n';
const card = (version, extra = [], head = []) => crlf([
  'BEGIN:VCARD', `VERSION:${version}`, ...head,
  ...(version === '3.0' ? ['N:虚构;名字;附加;先生;后缀'] : ['N:虚构;名字;附加;先生;后缀']),
  'FN:虚构 显示名', ...extra, 'END:VCARD',
]);
const codes = result => result.issues.map(issue => issue.code);
const withProperty = (result, property) =>
  result.issues.filter(issue => issue.property === property);
const check = raw => {
  const result = validateContact(raw);
  assert.equal(result.valid, result.issues.length === 0);
  return result;
};

test('合法 4.0 卡：结构、部分生日、两种 TEL、URI、扩展与 data URI 媒体均通过', () => {
  const raw = crlf([
    'BEGIN:VCARD', 'VERSION:4.0', 'UID;VALUE=text:fictional-4', 'FN:虚构 显示名',
    'N:虚构;名字;附加;先生;后缀', 'NICKNAME:小测,试验员', 'ORG:虚构\\, 公司;研发部',
    'item1.EMAIL;TYPE=work,pref:one@example.invalid',
    'ADR;TYPE=work:;;虚构路\\;一号;测试市;测试省;100000;虚构国',
    'TEL;VALUE=uri;TYPE=work:tel:+1-555-0100', 'TEL;TYPE=home:+1 (555) 010-0100',
    'BDAY:--0415', 'REV:19951031T222710Z', 'CATEGORIES:虚构,合成',
    'PHOTO:data:image/jpeg;base64\\,ZmFrZQ==', 'URL:https://example.invalid/a?b=c%20d',
    'GEO:geo:37.386013,-122.082932', 'GENDER:M;虚构', 'LANG:zh-Hans',
    'CLIENTPIDMAP:1;urn:uuid:3eef374e-7179-4196-a914-27358c3e6527',
    'X-ABLABEL:合成扩展', 'NOTE:第一行\\n第二行\\, 逗号', 'END:VCARD',
  ]);
  const result = check(raw);
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
});

test('合法 3.0 卡：N 必需、日期两种形态、REV 允许日期、TEL 电话值', () => {
  const raw = crlf([
    'BEGIN:VCARD', 'VERSION:3.0', 'N:虚构;名字;;;', 'FN:虚构 显示名', 'UID:fictional-3',
    'BDAY:1996-04-15', 'REV:1997-11-15', 'TEL;TYPE=HOME,VOICE:+1-555-0100',
    'ADR:;;虚构路;测试市', 'ORG:虚构公司;研发部', 'NOTE:合成\\, 文本',
    'PHOTO;ENCODING=b;TYPE=JPEG:ZmFrZQ==', 'X-SYNTHETIC:任意值', 'END:VCARD',
  ]);
  const result = check(raw);
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues, []);
});

test('4.0 日期规则：拒绝扩展日期与带时区的截断时间，接受部分生日与文本', () => {
  const extended = check(card('4.0', ['BDAY:1996-04-15']));
  assert.deepEqual(codes(extended), ['invalid-date']);
  assert.equal(extended.issues[0].property, 'BDAY');

  const truncatedZone = check(card('4.0', ['BDAY:--0415Z']));
  assert.deepEqual(codes(truncatedZone), ['invalid-date']);

  const impossible = check(card('4.0', ['BDAY:19961340']));
  assert.deepEqual(codes(impossible), ['invalid-date']);

  for (const value of ['BDAY:--0415', 'BDAY:--04', 'BDAY:---15', 'BDAY:19850412',
    'BDAY:1985-04', 'BDAY:T102200', 'BDAY:T-2200', 'BDAY;VALUE=text:circa 1800']) {
    assert.equal(check(card('4.0', [value])).valid, true, value);
  }
});

test('REV 规则按版本区分，诊断可按 property 定位', () => {
  for (const value of ['REV:19951031T222710Z', 'REV:19961022T140000-05']) {
    assert.equal(check(card('4.0', [value])).valid, true, value);
  }
  for (const value of ['REV:1995-10-31T22:27:10Z', 'REV:19951031',
    'REV:19961022T140000+05:30', 'REV;VALUE=timestamp:19961022T1400']) {
    const result = check(card('4.0', [value]));
    assert.deepEqual(codes(result), ['invalid-date'], value);
    assert.equal(result.issues[0].property, 'REV');
  }
  for (const value of ['REV:1995-10-31T22:27:10Z', 'REV:19951031T222710Z', 'REV:1997-11-15']) {
    assert.equal(check(card('3.0', [value])).valid, true, value);
  }
  const text = check(card('3.0', ['REV;VALUE=text:1997-11-15']));
  assert.deepEqual(codes(text), ['value-type']);
  assert.equal(text.issues[0].property, 'REV');
});

test('3.0 日期时间的时区偏移范围被检查，REV 与 BDAY 共用同一判定', () => {
  // RFC 2425 §5.8.4：time-numzone = sign time-hour [":"] time-minute，
  // 小时 00-23、分钟 00-59，基本与扩展写法都允许。
  for (const line of [
    'REV:19951031T222710+99:99', 'REV:19951031T222710-24:00',
    'REV:19951031T222710+05:60', 'REV:19951031T222710+9900',
    'BDAY:1953-10-15T23:10:00+99:99', 'BDAY:1987-09-27T08:30:00-24:00',
    'BDAY:1953-10-15T23:10:00+23:60',
  ]) {
    const result = check(card('3.0', [line]));
    assert.deepEqual(codes(result), ['invalid-date'], line);
    assert.equal(result.issues[0].property, line.slice(0, line.indexOf(':')), line);
  }
  for (const line of [
    'REV:19951031T222710', 'REV:19951031T222710Z', 'REV:19951031T222710+0530',
    'REV:19951031T222710+05:30', 'REV:19951031T222710-0800', 'REV:19951031T222710-05:00',
    'REV:19951031T222710+2300', 'REV:19951031T222710-0000',
    'BDAY:1953-10-15T23:10:00Z', 'BDAY:1987-09-27T08:30:00-06:00',
    'BDAY:1953-10-15T23:10:00+0530', 'BDAY:1953-10-15T23:10:00',
  ]) {
    assert.equal(check(card('3.0', [line])).valid, true, line);
  }
  // 4.0 的 TIMESTAMP 判定不受影响，越界偏移仍拒绝。
  assert.equal(check(card('4.0', ['REV:19961022T140000-05'])).valid, true);
  assert.deepEqual(codes(check(card('4.0', ['REV:19961022T140000-2400']))), ['invalid-date']);
});

test('多个可独立检查的问题全部汇总，REV 重复与非法值都保留', () => {
  const result = check(card('4.0', [
    'BDAY:1996-13-40', 'REV:not-a-time', 'REV:19951031T222710Z',
    'TEL;VALUE=uri:not a uri', 'NOTE:尾部\\t转义',
  ]));
  assert.equal(result.valid, false);
  const rev = withProperty(result, 'REV');
  assert.deepEqual(rev.map(issue => issue.code), ['duplicate-property', 'invalid-date']);
  assert.deepEqual(withProperty(result, 'BDAY').map(issue => issue.code), ['invalid-date']);
  assert.deepEqual(withProperty(result, 'TEL').map(issue => issue.code), ['invalid-uri']);
  assert.deepEqual(withProperty(result, 'NOTE').map(issue => issue.code), ['text-escape']);
});

test('普通 TEL 保持自由文本，4.0 显式 URI 电话合法，3.0 不接受 URI 电话', () => {
  // RFC 6350 §6.4.1：默认是单个自由文本，不按 URI 校验。
  assert.equal(check(card('4.0', ['TEL:not a uri at all'])).valid, true);
  assert.equal(check(card('4.0', ['TEL;VALUE=uri:tel:+1-555-0100'])).valid, true);
  // RFC 2426 §3.3.1/§4：3.0 TEL 只有 phone-number-value 与 TYPE 参数。
  assert.equal(check(card('3.0', ['TEL;TYPE=HOME:+1 (555) 010-0100'])).valid, true);
  const uriTel = check(card('3.0', ['TEL;VALUE=uri:tel:+1-555-0100']));
  assert.deepEqual(codes(uriTel), ['value-type']);
  assert.equal(uriTel.issues[0].category, 'invalid');

  const bad = check(card('4.0', ['TEL;VALUE=uri:not a uri']));
  assert.deepEqual(codes(bad), ['invalid-uri']);
  assert.equal(bad.issues[0].property, 'TEL');

  const emptyScheme = check(card('4.0', ['URL:example.invalid/x']));
  assert.deepEqual(codes(emptyScheme), ['invalid-uri']);
  const brokenPercent = check(card('4.0', ['URL:https://example.invalid/%zz']));
  assert.deepEqual(codes(brokenPercent), ['invalid-uri']);
  const relativeSource = check(card('4.0', ['SOURCE:relative/path']));
  assert.deepEqual(codes(relativeSource), ['invalid-uri']);
});

test('根结构、版本、必需与单值约束', () => {
  assert.deepEqual(codes(check(crlf(['BEGIN:VCARD', 'FN:x', 'END:VCARD']))), ['missing-version']);
  assert.deepEqual(codes(check(crlf(['BEGIN:VCARD', 'VERSION:2.1', 'FN:x', 'END:VCARD']))),
    ['unsupported-version']);
  assert.equal(check(crlf(['BEGIN:VCARD', 'VERSION:2.1', 'FN:x', 'END:VCARD'])).issues[0].category,
    'unsupported');

  const twice = check(crlf(['BEGIN:VCARD', 'VERSION:4.0', 'VERSION:4.0', 'FN:x', 'END:VCARD']));
  assert.ok(codes(twice).includes('duplicate-version'));

  const parameterized = check(crlf(['BEGIN:VCARD', 'VERSION;X=1:4.0', 'FN:x', 'END:VCARD']));
  assert.ok(codes(parameterized).includes('version-parameters'));

  const late = check(crlf(['BEGIN:VCARD', 'FN:x', 'VERSION:4.0', 'END:VCARD']));
  assert.deepEqual(codes(late), ['version-position']);

  const nested = check(crlf([
    'BEGIN:VCARD', 'VERSION:4.0', 'FN:x', 'REV:19951031T222710Z',
    'BEGIN:X-SYNTHETIC', 'X-A:1', 'END:X-SYNTHETIC', 'END:VCARD',
  ]));
  assert.deepEqual(codes(nested), ['nested-component']);
  assert.deepEqual(nested.issues[0].componentPath, [0]);

  const broken = check('BEGIN:VCARD\r\nVERSION:4.0\r\nFN:x\r\n');
  assert.deepEqual(codes(broken), ['structure']);
  assert.deepEqual(broken.issues[0].componentPath, []);

  assert.deepEqual(codes(check(crlf(['BEGIN:VCARD', 'VERSION:4.0', 'N:a;b;c;d;e', 'END:VCARD']))),
    ['missing-fn']);
  assert.deepEqual(codes(check(crlf(['BEGIN:VCARD', 'VERSION:3.0', 'FN:x', 'END:VCARD']))),
    ['missing-n']);
  assert.deepEqual(codes(check(crlf(['BEGIN:VCARD', 'VERSION:3.0', 'FN:a', 'FN:b', 'N:;;;;',
    'END:VCARD']))), ['duplicate-fn']);
  assert.deepEqual(codes(check(crlf(['BEGIN:VCARD', 'VERSION:4.0', 'FN:x', 'UID:', 'END:VCARD']))),
    ['empty-uid']);
  assert.deepEqual(codes(check(crlf(['BEGIN:VCARD', 'VERSION:4.0', 'FN: ', 'END:VCARD']))),
    ['empty-fn']);
});

test('结构化值的组件数量按版本检查，空组件不判错', () => {
  const bare = (version, n, extra = []) => crlf([
    'BEGIN:VCARD', `VERSION:${version}`, `N:${n}`, 'FN:虚构', ...extra, 'END:VCARD',
  ]);
  assert.equal(check(bare('4.0', '虚构;名字;;;')).valid, true);
  assert.deepEqual(codes(check(bare('4.0', 'a;b;c'))), ['structured-value']);
  assert.deepEqual(codes(check(bare('4.0', ';;;;'))), []); // errata 3377：空组件合法
  assert.deepEqual(codes(check(card('4.0', ['ADR:;;路;城;省;100000']))), ['structured-value']);
  // 3.0 的 N 允许 1 至 5 段、ADR 允许 1 至 7 段。
  assert.equal(check(bare('3.0', 'a', ['ADR:;;路'])).valid, true);
  assert.deepEqual(codes(check(bare('3.0', 'a;b;c;d;e;f'))), ['structured-value']);
  assert.deepEqual(codes(check(bare('3.0', 'a', ['ADR:1;2;3;4;5;6;7;8']))),
    ['structured-value']);
  assert.deepEqual(codes(check(bare('4.0', 'a;b;c;d;e', ['GENDER:X;说明']))),
    ['structured-value']);
  assert.deepEqual(codes(check(bare('4.0', 'a;b;c;d;e', ['CLIENTPIDMAP:1;not a uri']))),
    ['structured-value']);
  assert.deepEqual(codes(check(bare('4.0', 'a;b;c;d;e', ['LANG:not a tag']))), ['invalid-value']);
  assert.deepEqual(codes(check(bare('4.0', 'a;b;c;d;e', ['TZ;VALUE=utc-offset:+08:00']))),
    ['invalid-value']);
});

test('旧编码与无法确认的语义报 unsupported，扩展属性按扩展语法保留', () => {
  const charset = check(card('3.0', ['NOTE;CHARSET=ISO-8859-1:abc']));
  assert.deepEqual(codes(charset), ['legacy-charset']);
  assert.equal(charset.issues[0].category, 'unsupported');
  assert.equal(charset.issues[0].property, 'NOTE');

  const quoted = check(card('3.0', ['NOTE;ENCODING=QUOTED-PRINTABLE:=E4=BD=A0']));
  assert.deepEqual(codes(quoted), ['legacy-encoding']);
  assert.equal(quoted.issues[0].category, 'unsupported');

  const extension = check(card('4.0', ['X-SYNTHETIC;X-PARAM=任意值:任意内容 \\ 原样',
    'X-ABLABEL:合成']));
  assert.equal(extension.valid, true);

  const unknownType = check(card('4.0', ['TEL;VALUE=x-synthetic:foo']));
  assert.deepEqual(codes(unknownType), ['value-type']);
  assert.equal(unknownType.issues[0].category, 'unsupported');

  const wrongType = check(card('4.0', ['FN;VALUE=uri:https://example.invalid/x']));
  assert.deepEqual(codes(wrongType), ['value-type']);
  assert.equal(wrongType.issues[0].category, 'invalid');

  // 4.0 的 PHOTO 只有 URI 值；内联二进制改用 data: URI 表达。
  assert.equal(check(card('4.0', ['PHOTO:data:image/jpeg;base64\\,ZmFrZQ=='])).valid, true);
  const inline = check(card('4.0', ['PHOTO;ENCODING=b;TYPE=JPEG:ZmFrZQ==']));
  assert.deepEqual(codes(inline), ['encoding-parameter']);
  assert.equal(inline.issues[0].category, 'invalid');
  // 3.0 的内联二进制仍是合法写法，坏 BASE64 报 invalid-binary。
  assert.deepEqual(codes(check(card('3.0', ['PHOTO;ENCODING=b:不是 base64']))), ['invalid-binary']);
});

test('诊断安全：不含合成个人值、UID、原文或底层异常', () => {
  const secrets = ['秘密姓名', 'secret-uid-0001', 'secret-value-9999', 'tel:+1-999-000-0000'];
  const raw = crlf([
    'BEGIN:VCARD', 'VERSION:4.0',
    `UID;VALUE=text:${secrets[1]}`, `FN:${secrets[0]}`,
    'REV:secret-value-9999', `TEL;VALUE=uri:${secrets[3]}`,
    `BDAY:${secrets[2]}`, 'NOTE:对照\\q', 'END:VCARD',
  ]);
  const result = check(raw);
  assert.equal(result.valid, false);
  assert.ok(result.issues.length >= 3);
  const serialized = JSON.stringify(result);
  for (const secret of secrets) {
    assert.equal(serialized.includes(secret), false, `issue leaked ${secret}`);
  }
  assert.equal(/Error|exception|undefined/.test(serialized), false);
  for (const issue of result.issues) {
    assert.equal(typeof issue.code, 'string');
    assert.ok(issue.category === 'invalid' || issue.category === 'unsupported');
    assert.ok(issue.message.length > 0);
    assert.deepEqual(issue.componentPath, []);
    assert.ok(issue.property === undefined || /^[A-Z-]+$/.test(issue.property));
  }
});

test('不改原文，也不改变既有读取与编辑入口的宽松契约', () => {
  const raw = crlf([
    'BEGIN:VCARD', 'VERSION:4.0', 'UID;VALUE=text:fictional', 'FN:虚构 显示名',
    'N:虚构;名字;;;', 'BDAY:1996-04-15', 'REV:not-a-time', 'NOTE:保留原文',
    'END:VCARD',
  ]);
  const before = raw;
  const result = check(raw);
  assert.equal(result.valid, false);
  assert.equal(raw, before);

  // 读取继续保留原文与全部属性，不因新校验收紧。
  const contact = parseContact(raw);
  assert.equal(contact.raw, raw);
  assert.equal(contact.properties.length, 7);
  assert.equal(parseContact(raw).raw, before);

  // 旧编辑入口照旧工作，也不静默修复已报告的问题。
  const renamed = updateContactName(raw, '新显示名');
  assert.match(renamed, /FN:新显示名\r\n/);
  assert.match(renamed, /BDAY:1996-04-15/);
  assert.match(renamed, /REV:not-a-time/);
  assert.equal(check(renamed).valid, false);
  assert.ok(codes(check(renamed)).includes('invalid-date'));

  const updated = updateContact(raw, { firstProperties: { note: '改写备注' } });
  assert.match(updated, /NOTE:改写备注/);
  assert.ok(codes(check(updated)).includes('invalid-date'));
});

test('新建入口的默认输出可按新校验区分 4.0 与 3.0 的必需属性', () => {
  const modern = buildContact({ name: '虚构 显示名', uid: 'fictional-build-4' });
  assert.equal(check(modern).valid, true);

  // 3.0 要求 N，而 buildContact 不推导结构化姓名：新校验如实报告，不代写。
  const legacy = buildContact({ name: '虚构 显示名', version: '3.0', uid: 'fictional-build-3' });
  assert.deepEqual(codes(check(legacy)), ['missing-n']);
});
