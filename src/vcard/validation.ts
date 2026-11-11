import { decodeText, parseDocument, properties } from '../content/index.js';
import type { Component, Property } from '../content/index.js';
import type { ContentValidationIssue, ContentValidationResult } from '../content/validation.js';
import { checkParameters } from './parameters.js';
import { splitText, supportedTextEscapes, validateProperty } from './properties.js';
import type { ContactVersion } from './types.js';
import {
  isBase64, isDate30, isDate40, isDateAndOrTime40, isDateTime30, isDateTime40, isGeo30,
  isLanguageTag, isTimestamp40, isUri, isUtcOffset,
} from './values.js';

/**
 * 独立整卡校验只检查文本，不修改或重新序列化原文，也不访问网络。
 * 检查范围见 README 与 B00；未列出的属性和值语义不做声明，扩展属性按扩展语法保留。
 */

type Category = ContentValidationIssue['category'];

type Kind =
  | 'text' | 'uri' | 'binary' | 'date' | 'date-time' | 'timestamp' | 'date-and-or-time'
  | 'utc-offset' | 'language-tag' | 'geo30'
  // 3.0 TEL 的 phone-number 值按 TEXT 检查，但与显式 VALUE=text 是不同类型。
  | 'phone-number'
  // 3.0 的 BDAY/REV 未声明 VALUE 时，RFC 2426 §4 允许 date 或 date-time。
  | 'date-or-date-time'
  // 3.0 AGENT 默认值是内联 vCard 对象，本次不解析。
  | 'inline-vcard';

type Structure = 'n' | 'adr' | 'gender' | 'clientpidmap';

interface PropertySpec {
  /** 未声明 VALUE、也没有 ENCODING=b 时的默认值类型。 */
  readonly kind: Kind;
  /** 该属性允许显式声明的 VALUE 类型；默认类型不自动包含在内。 */
  readonly declared: readonly Kind[];
  readonly structure?: Structure;
}

/**
 * 4.0 值类型按 RFC 6350 各属性 ABNF：PHOTO/LOGO/SOUND 只有 URI，KEY 为 URI 或 TEXT，
 * UID 默认 URI 但可显式重置为 text。declared 逐属性照抄各自 ABNF 允许的 VALUE 形式。
 */
const specs40: Readonly<Record<string, PropertySpec>> = {
  SOURCE: { kind: 'uri', declared: ['uri'] },
  KIND: { kind: 'text', declared: ['text'] },
  FN: { kind: 'text', declared: ['text'] },
  N: { kind: 'text', declared: ['text'], structure: 'n' },
  NICKNAME: { kind: 'text', declared: ['text'] },
  PHOTO: { kind: 'uri', declared: ['uri'] },
  BDAY: { kind: 'date-and-or-time', declared: ['date-and-or-time', 'text'] },
  ANNIVERSARY: { kind: 'date-and-or-time', declared: ['date-and-or-time', 'text'] },
  GENDER: { kind: 'text', declared: ['text'], structure: 'gender' },
  ADR: { kind: 'text', declared: ['text'], structure: 'adr' },
  TEL: { kind: 'text', declared: ['text', 'uri'] },
  EMAIL: { kind: 'text', declared: ['text'] },
  IMPP: { kind: 'uri', declared: ['uri'] },
  LANG: { kind: 'language-tag', declared: ['language-tag'] },
  TZ: { kind: 'text', declared: ['text', 'uri', 'utc-offset'] },
  GEO: { kind: 'uri', declared: ['uri'] },
  TITLE: { kind: 'text', declared: ['text'] },
  ROLE: { kind: 'text', declared: ['text'] },
  LOGO: { kind: 'uri', declared: ['uri'] },
  ORG: { kind: 'text', declared: ['text'] },
  MEMBER: { kind: 'uri', declared: ['uri'] },
  RELATED: { kind: 'uri', declared: ['uri', 'text'] },
  CATEGORIES: { kind: 'text', declared: ['text'] },
  NOTE: { kind: 'text', declared: ['text'] },
  PRODID: { kind: 'text', declared: ['text'] },
  REV: { kind: 'timestamp', declared: ['timestamp'] },
  SOUND: { kind: 'uri', declared: ['uri'] },
  // §6.7.6：默认单个 URI，可显式重置为 text；默认不接受相对引用。
  UID: { kind: 'uri', declared: ['uri', 'text'] },
  CLIENTPIDMAP: { kind: 'text', declared: ['text'], structure: 'clientpidmap' },
  URL: { kind: 'uri', declared: ['uri'] },
  KEY: { kind: 'uri', declared: ['uri', 'text'] },
  FBURL: { kind: 'uri', declared: ['uri'] },
  CALADRURI: { kind: 'uri', declared: ['uri'] },
  CALURI: { kind: 'uri', declared: ['uri'] },
  XML: { kind: 'text', declared: ['text'] },
};

/**
 * 3.0 值类型按 RFC 2426 各属性定义：PHOTO/LOGO/SOUND 默认 binary、可声明 binary 或 uri，
 * KEY 默认 binary、可声明 text 或 binary（§2.4.1 与 verified errata 1549 已把
 * VALUE=binary 补进 key-bin-param），TZ 默认 utc-offset、可重置为 text，
 * GEO 为两个 float，TEL 为 §4 的 phone-number-value，AGENT 默认内联 vCard。
 * binary 值另受 §2.4.1 约束：内联编码数据必须声明 ENCODING=b。
 */
const specs30: Readonly<Record<string, PropertySpec>> = {
  FN: { kind: 'text', declared: ['text'] },
  N: { kind: 'text', declared: ['text'], structure: 'n' },
  NICKNAME: { kind: 'text', declared: ['text'] },
  PHOTO: { kind: 'binary', declared: ['binary', 'uri'] },
  BDAY: { kind: 'date-or-date-time', declared: ['date', 'date-time'] },
  ADR: { kind: 'text', declared: ['text'], structure: 'adr' },
  LABEL: { kind: 'text', declared: ['text'] },
  TEL: { kind: 'phone-number', declared: ['phone-number'] },
  EMAIL: { kind: 'text', declared: ['text'] },
  MAILER: { kind: 'text', declared: ['text'] },
  TZ: { kind: 'utc-offset', declared: ['utc-offset', 'text'] },
  GEO: { kind: 'geo30', declared: [] },
  TITLE: { kind: 'text', declared: ['text'] },
  ROLE: { kind: 'text', declared: ['text'] },
  LOGO: { kind: 'binary', declared: ['binary', 'uri'] },
  AGENT: { kind: 'inline-vcard', declared: ['text', 'uri'] },
  ORG: { kind: 'text', declared: ['text'] },
  CATEGORIES: { kind: 'text', declared: ['text'] },
  NOTE: { kind: 'text', declared: ['text'] },
  PRODID: { kind: 'text', declared: ['text'] },
  REV: { kind: 'date-or-date-time', declared: ['date-time', 'date'] },
  'SORT-STRING': { kind: 'text', declared: ['text'] },
  SOUND: { kind: 'binary', declared: ['binary', 'uri'] },
  UID: { kind: 'text', declared: ['text'] },
  URL: { kind: 'uri', declared: ['uri'] },
  CLASS: { kind: 'text', declared: ['text'] },
  NAME: { kind: 'text', declared: ['text'] },
  PROFILE: { kind: 'text', declared: ['text'] },
  SOURCE: { kind: 'uri', declared: ['uri'] },
  KEY: { kind: 'binary', declared: ['text', 'binary'] },
};

/** 两个版本共有的 VALUE 取值到检查种类的映射；BINARY 是 3.0 的写法。 */
const declaredKinds40: Readonly<Record<string, Kind>> = {
  TEXT: 'text',
  URI: 'uri',
  BINARY: 'binary',
  DATE: 'date',
  'DATE-TIME': 'date-time',
  TIMESTAMP: 'timestamp',
  'DATE-AND-OR-TIME': 'date-and-or-time',
  'UTC-OFFSET': 'utc-offset',
  'LANGUAGE-TAG': 'language-tag',
};

/**
 * 只在 3.0 登记的 VALUE 取值：RFC 2426 §4 的 text-param 用 "ptext"，
 * §2.4.3 另有 PHONE-NUMBER 扩展类型（值仍是 text）；4.0 无这些取值。
 */
const declaredKinds30: Readonly<Record<string, Kind>> = {
  ...declaredKinds40,
  PTEXT: 'text',
  'PHONE-NUMBER': 'phone-number',
};

/** 单值约束：出现多次即视为结构错误。 */
const uniqueIn40 = ['KIND', 'N', 'BDAY', 'ANNIVERSARY', 'GENDER', 'PRODID', 'REV', 'UID'];
const uniqueIn30 = ['N', 'BDAY', 'PRODID', 'REV', 'UID'];

const messages = {
  structure: '无法按 vCard 3.0 或 4.0 解析整张卡的结构',
  'nested-component': '联系人卡内不允许嵌套组件',
  'missing-version': '缺少必需的 VERSION 属性',
  'duplicate-version': 'VERSION 属性重复',
  'version-parameters': 'VERSION 不允许分组或参数',
  'unsupported-version': '仅支持 vCard 3.0 与 4.0',
  'version-position': '4.0 的 VERSION 必须紧跟 BEGIN',
  'missing-fn': '缺少必需的 FN 属性',
  'duplicate-fn': '3.0 要求唯一的 FN 属性',
  'missing-n': '3.0 要求必需的 N 属性',
  'empty-fn': 'FN 不能为空',
  'empty-uid': 'UID 不能为空',
  'duplicate-property': '该属性只允许出现一次',
  'property-syntax': '属性头不符合 vCard 语法',
  'parameter-cardinality': '属性参数只能有一个值',
  'invalid-pref': 'PREF 必须是 1 到 100 的单个整数',
  'invalid-type': 'TYPE 取值不能用于该属性',
  'encoding-parameter': 'ENCODING 参数的写法不符合该版本',
  'legacy-encoding': '属性使用了无法确认的旧式编码',
  'legacy-charset': '属性使用了非 UTF-8 字符集，无法确认文本内容',
  'text-escape': 'TEXT 值包含不支持的转义序列',
  'structured-value': '结构化值的组件数量不符合该属性',
  'value-type': 'VALUE 类型与该属性不匹配',
  'invalid-date': '日期或日期时间值不符合该版本的格式',
  'invalid-uri': 'URI 值不是合法的绝对 URI',
  'invalid-binary': 'BASE64 数据格式不合法',
  'invalid-value': '值不符合该属性的格式',
  'unsupported-value': '该属性的值语义尚未校验',
} as const;

type Code = keyof typeof messages;

function issue(
  code: Code,
  category: Category,
  componentPath: readonly number[] = [],
  property?: string,
  message: string = messages[code],
): ContentValidationIssue {
  return { code, category, message, componentPath, ...(property === undefined ? {} : { property }) };
}

function specFor(name: string, version: ContactVersion): PropertySpec | undefined {
  return (version === '4.0' ? specs40 : specs30)[name];
}

function isBlankText(value: string): boolean {
  return decodeText(value).trim() === '';
}

/** 结构化值的组件数量；空组件按 verified errata 3377 合法，不做额外判断。 */
function checkStructure(
  property: Property, structure: Structure, version: ContactVersion, issues: ContentValidationIssue[],
): void {
  const segments = splitText(property.value, ';');
  const { name } = property;
  if (structure === 'n') {
    const count = segments.length;
    if (version === '4.0' ? count !== 5 : count < 1 || count > 5) {
      issues.push(issue('structured-value', 'invalid', [], name));
    }
    return;
  }
  if (structure === 'adr') {
    const count = segments.length;
    if (version === '4.0' ? count !== 7 : count < 1 || count > 7) {
      issues.push(issue('structured-value', 'invalid', [], name));
    }
    return;
  }
  if (structure === 'gender') {
    const sex = segments[0] ?? '';
    if (segments.length > 2 || (sex !== '' && !/^[MFONU]$/i.test(sex))) {
      issues.push(issue('structured-value', 'invalid', [], name));
    }
    return;
  }
  // CLIENTPIDMAP：数字 pid 加 URI。
  if (segments.length !== 2 || !/^\d+$/.test(segments[0] ?? '') || !isUri(segments[1] ?? '')) {
    issues.push(issue('structured-value', 'invalid', [], name));
  }
}

function checkValue(
  property: Property, kind: Kind, spec: PropertySpec, version: ContactVersion,
  issues: ContentValidationIssue[],
): void {
  const { value, name } = property;
  switch (kind) {
    case 'text':
    case 'phone-number':
      // 3.0 TEL 的 phone-number 值按 TEXT 检查，不做号码规范化。
      // 转义非法时结构化分段不可靠，只报告转义问题。
      if (!supportedTextEscapes(value)) {
        issues.push(issue('text-escape', 'invalid', [], name));
        return;
      }
      if (spec.structure) checkStructure(property, spec.structure, version, issues);
      return;
    case 'uri':
      if (!isUri(value)) issues.push(issue('invalid-uri', 'invalid', [], name));
      return;
    case 'binary':
      if (!isBase64(value)) issues.push(issue('invalid-binary', 'invalid', [], name));
      return;
    case 'language-tag':
      if (!isLanguageTag(value)) issues.push(issue('invalid-value', 'invalid', [], name));
      return;
    case 'utc-offset':
      if (!isUtcOffset(value, version)) issues.push(issue('invalid-value', 'invalid', [], name));
      return;
    case 'geo30':
      if (!isGeo30(splitText(value, ';'))) {
        issues.push(issue('invalid-value', 'invalid', [], name));
      }
      return;
    case 'date':
      if (!(version === '4.0' ? isDate40(value) : isDate30(value))) {
        issues.push(issue('invalid-date', 'invalid', [], name));
      }
      return;
    case 'date-time':
      if (!(version === '4.0' ? isDateTime40(value) : isDateTime30(value))) {
        issues.push(issue('invalid-date', 'invalid', [], name));
      }
      return;
    case 'timestamp':
      if (!isTimestamp40(value)) issues.push(issue('invalid-date', 'invalid', [], name));
      return;
    case 'date-and-or-time':
      if (!isDateAndOrTime40(value)) issues.push(issue('invalid-date', 'invalid', [], name));
      return;
    case 'date-or-date-time':
      if (!(isDate30(value) || isDateTime30(value))) {
        issues.push(issue('invalid-date', 'invalid', [], name));
      }
      return;
    case 'inline-vcard':
      // AGENT 默认值是内联 vCard 对象，本次不解析其嵌套内容。
      issues.push(issue('unsupported-value', 'unsupported', [], name));
      return;
  }
}

/** 显式 VALUE、ENCODING 与 MEDIATYPE 决定实际检查的种类。 */
function resolveKind(
  property: Property, spec: PropertySpec, version: ContactVersion, binary: boolean,
): Kind | 'unknown' | 'mismatched' {
  const token = property.parameters.get('VALUE')?.[0]?.toUpperCase();
  const table = version === '4.0' ? declaredKinds40 : declaredKinds30;
  let declared: Kind | undefined;
  if (token !== undefined) {
    declared = table[token];
    if (!declared) return 'unknown';
    // 显式声明必须在该属性自己的 ABNF 允许范围内，而不是“值能解释就行”。
    if (!spec.declared.includes(declared)) return 'mismatched';
  }
  if (binary) {
    // ENCODING=b 表示二进制值：显式声明必须同为 binary，否则参数互相冲突。
    if (declared !== undefined && declared !== 'binary') return 'mismatched';
    return spec.kind === 'binary' || spec.declared.includes('binary')
      ? 'binary' : 'mismatched';
  }
  if (declared !== undefined) return declared;
  if (property.parameters.has('MEDIATYPE') && spec.kind === 'uri') return 'uri';
  return spec.kind;
}

const parameterCodes = {
  cardinality: 'parameter-cardinality',
  pref: 'invalid-pref',
  type: 'invalid-type',
  'encoding-invalid': 'encoding-parameter',
  'encoding-unsupported': 'legacy-encoding',
  charset: 'legacy-charset',
} as const satisfies Record<string, Code>;

function checkProperty(
  property: Property, version: ContactVersion, issues: ContentValidationIssue[],
): void {
  const spec = specFor(property.name, version);
  try {
    validateProperty(property);
  } catch {
    issues.push(issue('property-syntax', 'invalid', [], property.name));
    return;
  }
  // 未知扩展属性：既不算错误，也不冒充已验证。
  if (!spec) return;
  const parameters = checkParameters(property, version);
  for (const problem of parameters.problems) {
    issues.push(issue(parameterCodes[problem.code], problem.category, [],
      property.name, problem.message));
  }
  if (parameters.blocking) return;
  // 空身份已由根级检查报告，不再重复报值格式。
  if ((property.name === 'FN' || property.name === 'UID') && isBlankText(property.value)) return;
  const kind = resolveKind(property, spec, version, parameters.binary);
  if (kind === 'unknown') {
    issues.push(issue('value-type', 'unsupported', [], property.name));
    return;
  }
  if (kind === 'mismatched') {
    issues.push(issue('value-type', 'invalid', [], property.name));
    return;
  }
  // RFC 2426 §2.4.1：内联二进制必须用 ENCODING=b 声明编码格式。
  if (kind === 'binary' && !parameters.binary) {
    issues.push(issue('encoding-parameter', 'invalid', [], property.name,
      '3.0 内联二进制必须声明 ENCODING=b'));
    return;
  }
  checkValue(property, kind, spec, version, issues);
}

/** 检查版本、必要身份与单值约束，返回可继续做语义检查的版本。 */
function checkRoot(
  root: Component, issues: ContentValidationIssue[],
): ContactVersion | undefined {
  for (const [index] of root.children.entries()) {
    issues.push(issue('nested-component', 'invalid', [index]));
  }
  const versions = properties(root, 'VERSION');
  if (!versions.length) {
    issues.push(issue('missing-version', 'invalid', [], 'VERSION'));
    return undefined;
  }
  if (versions.length > 1) issues.push(issue('duplicate-version', 'invalid', [], 'VERSION'));
  const versionProperty = versions[0]!;
  if (versionProperty.prefix.toUpperCase() !== 'VERSION') {
    issues.push(issue('version-parameters', 'invalid', [], 'VERSION'));
  }
  const version = versionProperty.value;
  if (version !== '3.0' && version !== '4.0') {
    issues.push(issue('unsupported-version', 'unsupported', [], 'VERSION'));
    return undefined;
  }
  if (version === '4.0' && root.properties[0] !== versionProperty) {
    issues.push(issue('version-position', 'invalid', [], 'VERSION'));
  }
  const fn = properties(root, 'FN');
  if (!fn.length) {
    issues.push(issue('missing-fn', 'invalid', [], 'FN'));
  } else if (version === '3.0' && fn.length > 1) {
    issues.push(issue('duplicate-fn', 'invalid', [], 'FN'));
  }
  if (version === '3.0' && !properties(root, 'N').length) {
    issues.push(issue('missing-n', 'invalid', [], 'N'));
  }
  const unique = version === '4.0' ? uniqueIn40 : uniqueIn30;
  for (const name of unique) {
    const found = properties(root, name);
    if (found.length > 1) issues.push(issue('duplicate-property', 'invalid', [], name));
  }
  for (const name of ['FN', 'UID']) {
    for (const property of properties(root, name)) {
      if (isBlankText(property.value)) {
        issues.push(issue(name === 'FN' ? 'empty-fn' : 'empty-uid', 'invalid', [], name));
      }
    }
  }
  return version;
}

/** 独立检查整张 3.0/4.0 卡；valid 为真表示完成约定范围检查且没有阻塞问题。 */
export function validateContact(raw: string): ContentValidationResult {
  let root: Component;
  try {
    root = parseDocument(raw, 'VCARD').root;
  } catch {
    return { valid: false, issues: [issue('structure', 'invalid')] };
  }
  const issues: ContentValidationIssue[] = [];
  const version = checkRoot(root, issues);
  if (!version) return { valid: issues.length === 0, issues };
  for (const property of root.properties) {
    if (property.name === 'VERSION') continue;
    checkProperty(property, version, issues);
  }
  return { valid: issues.length === 0, issues };
}
