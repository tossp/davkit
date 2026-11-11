import type { Property } from '../content/index.js';
import type { ContactVersion } from './types.js';

/**
 * 版本感知的参数检查，只落实规范明确禁止或无歧义的形式：
 * 4.0 的 PREF 范围（RFC 6350 §5.3）、TEL/RELATED 专属 TYPE 的跨属性使用
 * （§5.6、§6.4.1、§6.6.6）、ENCODING 在各版本的存在与写法
 * （4.0 无 ENCODING 参数；3.0 §5 只允许 "b"）。其他参数只检查基数，
 * 不猜测 TYPE/ALTID/PID 等词表边界。
 */

export type ParameterCode =
  | 'cardinality' | 'pref' | 'type'
  // 版本不允许的编码写法，与无法确认内容的旧编码分开报告。
  | 'encoding-invalid' | 'encoding-unsupported' | 'charset';

export interface ParameterProblem {
  readonly code: ParameterCode;
  readonly category: 'invalid' | 'unsupported';
  readonly message: string;
}

export interface ParameterResult {
  /** 存在无法继续按值类型检查的问题时为 true（例如编码形式未知）。 */
  readonly blocking: boolean;
  /** 已确认 ENCODING=b 的二进制表示。 */
  readonly binary: boolean;
  readonly problems: readonly ParameterProblem[];
}

const cardinalityNames = ['VALUE', 'ENCODING', 'CHARSET'] as const;

/**
 * RFC 6350 §5.6 列出允许 TYPE 的已定义属性，并规定
 * "The TYPE parameter MUST NOT be applied on other properties defined in this document."
 * 未在本表登记的扩展属性不受该限制（本文档没有为它们定义 TYPE 语义）。
 */
const typeProperties = new Set([
  'FN', 'NICKNAME', 'PHOTO', 'ADR', 'TEL', 'EMAIL', 'IMPP', 'LANG', 'TZ', 'GEO',
  'TITLE', 'ROLE', 'LOGO', 'ORG', 'RELATED', 'CATEGORIES', 'NOTE', 'SOUND', 'URL',
  'KEY', 'FBURL', 'CALADRURI', 'CALURI',
]);

/** RFC 6350 §6.4.1 的 type-param-tel，只能用于 TEL。 */
const telTypes = new Set(['text', 'voice', 'fax', 'cell', 'video', 'pager', 'textphone']);

/** RFC 6350 §6.6.6 的 type-param-related，只能用于 RELATED。 */
const relatedTypes = new Set([
  'contact', 'acquaintance', 'friend', 'met', 'co-worker', 'colleague', 'co-resident',
  'neighbor', 'child', 'parent', 'sibling', 'spouse', 'kin', 'muse', 'crush', 'date',
  'sweetheart', 'me', 'agent', 'emergency',
]);

function values(property: Property, name: string): readonly string[] | undefined {
  return property.parameters.get(name);
}

function checkPref(property: Property, problems: ParameterProblem[]): void {
  const pref = values(property, 'PREF');
  if (!pref) return;
  // RFC 6350 §5.3：单值整数 1–100。
  if (pref.length !== 1 || !/^([1-9]\d?|100)$/.test(pref[0] ?? '')) {
    problems.push({
      code: 'pref', category: 'invalid', message: 'PREF 必须是 1 到 100 的单个整数',
    });
  }
}

function checkType(property: Property, problems: ParameterProblem[]): void {
  const types = values(property, 'TYPE');
  if (!types) return;
  // 问题在参数适用性，与 TYPE 取值是标准词还是 x-name 无关。
  if (!typeProperties.has(property.name)) {
    problems.push({
      code: 'type', category: 'invalid', message: '该属性不允许 TYPE 参数',
    });
    return;
  }
  const lowered = types.map(value => value.toLowerCase());
  if (property.name !== 'TEL' && lowered.some(value => telTypes.has(value))) {
    problems.push({
      code: 'type', category: 'invalid', message: 'TEL 专属的 TYPE 值不能用于其他属性',
    });
  }
  if (property.name !== 'RELATED' && lowered.some(value => relatedTypes.has(value))) {
    problems.push({
      code: 'type', category: 'invalid', message: 'RELATED 专属的 TYPE 值不能用于其他属性',
    });
  }
}

function checkEncoding(
  property: Property, version: ContactVersion, result: { binary: boolean; blocking: boolean },
  problems: ParameterProblem[],
): void {
  const encoding = values(property, 'ENCODING');
  if (!encoding) return;
  const declared = (encoding[0] ?? '').toLowerCase();
  if (version === '4.0') {
    // RFC 6350 没有 ENCODING 参数：内联二进制在 4.0 用 URI（如 data:）表达。
    result.blocking = true;
    problems.push({
      code: 'encoding-invalid', category: 'invalid', message: '4.0 不允许 ENCODING 参数',
    });
    return;
  }
  if (declared === 'b') {
    result.binary = true;
    return;
  }
  result.blocking = true;
  if (declared === 'base64') {
    // RFC 2426 §5：3.0 只允许 "B" 编码，"BASE64" 标签不是合法写法。
    problems.push({
      code: 'encoding-invalid', category: 'invalid', message: '3.0 只允许 ENCODING=b',
    });
    return;
  }
  // 其余形式（含 2.1 的 QUOTED-PRINTABLE）无法确认内容，按 unsupported 处理。
  problems.push({
    code: 'encoding-unsupported', category: 'unsupported', message: '无法确认的 ENCODING 形式',
  });
}

function checkCharset(property: Property, problems: ParameterProblem[]): boolean {
  const charset = values(property, 'CHARSET');
  if (!charset) return false;
  if (charset.length === 1 && (charset[0] ?? '').toUpperCase() === 'UTF-8') return false;
  // RFC 2426 §5 已删去 CHARSET 参数；非 UTF-8 声明意味着字节含义未知。
  problems.push({
    code: 'charset', category: 'unsupported', message: '属性使用了非 UTF-8 字符集，无法确认文本内容',
  });
  return true;
}

/** 检查一张属性行的参数；blocking 为真时不再按值类型继续检查。 */
export function checkParameters(
  property: Property, version: ContactVersion,
): ParameterResult {
  const problems: ParameterProblem[] = [];
  let blocking = false;
  for (const name of cardinalityNames) {
    const found = values(property, name);
    if (found && found.length !== 1) {
      return {
        blocking: true, binary: false,
        problems: [{
          code: 'cardinality', category: 'invalid', message: `${name} 参数只能有一个值`,
        }],
      };
    }
  }
  if (checkCharset(property, problems)) blocking = true;
  const encoding = { binary: false, blocking: false };
  checkEncoding(property, version, encoding, problems);
  if (encoding.blocking) blocking = true;
  if (version === '4.0') {
    checkPref(property, problems);
    checkType(property, problems);
  }
  return { blocking, binary: encoding.binary, problems };
}
