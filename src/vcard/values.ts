/**
 * vCard 值的格式检查。
 *
 * 只覆盖已声明的检查范围：4.0 的 date/time/date-time/timestamp/utc-offset/URI
 * （RFC 6350 §3.3、§4.3，含 verified errata 3484 对截断时间不得带时区的澄清），
 * 3.0 的 date/date-time/utc-offset/float（RFC 2426 §4 引用 RFC 2425 §5.8.4），
 * 以及 BASE64 编码的 binary-value（RFC 2426 §4 引用 RFC 2047 "B" 编码）。
 * 不做规范化、不解释时区，也不是完整的 RFC 语法解析器。
 */

const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isMonth(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 12;
}

/** 月份未知时按闰年判断，只拒绝不可能出现的日号。 */
function isDay(month: number, day: number, year = 2000): boolean {
  if (!Number.isInteger(day) || day < 1) return false;
  const limit = month === 2 && isLeapYear(year) ? 29 : monthDays[month - 1] ?? 0;
  return day <= limit;
}

function isHour(value: number): boolean {
  return value >= 0 && value <= 23;
}

function isMinute(value: number): boolean {
  return value >= 0 && value <= 59;
}

/** 允许闰秒 60。 */
function isSecond(value: number): boolean {
  return value >= 0 && value <= 60;
}

/** 4.0 DATE：YYYY、YYYYMMDD、YYYY-MM、--MM、--MMDD、---DD。 */
export function isDate40(value: string): boolean {
  let match = /^(\d{4})$/.exec(value);
  if (match) return true;
  match = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (match) return isMonth(+match[2]!) && isDay(+match[2]!, +match[3]!, +match[1]!);
  match = /^(\d{4})-(\d{2})$/.exec(value);
  if (match) return isMonth(+match[2]!);
  match = /^--(\d{2})(\d{2})?$/.exec(value);
  if (match) return isMonth(+match[1]!) && (match[2] === undefined || isDay(+match[1]!, +match[2]!));
  match = /^---(\d{2})$/.exec(value);
  return !!match && isDay(1, +match[1]!);
}

/** 截断时间（以 "-" 开头）按 verified errata 3484 不得携带时区。 */
function splitZone40(value: string): { body: string; zone?: string } {
  if (value.startsWith('-')) return { body: value };
  if (value.endsWith('Z')) return { body: value.slice(0, -1), zone: 'Z' };
  const match = /[+-]\d{2}(\d{2})?$/.exec(value);
  if (match && match.index > 0) return { body: value.slice(0, match.index), zone: match[0] };
  return { body: value };
}

function isZone40(zone: string): boolean {
  if (zone === 'Z') return true;
  const match = /^[+-](\d{2})(\d{2})?$/.exec(zone);
  return !!match && isHour(+match[1]!) && (match[2] === undefined || isMinute(+match[2]!));
}

function isTimeOfDay40(body: string, truncatedAllowed: boolean): boolean {
  let match = /^(\d{2})(\d{2})?(\d{2})?$/.exec(body);
  if (match) {
    return isHour(+match[1]!) && (match[2] === undefined || isMinute(+match[2]!)) &&
      (match[3] === undefined || isSecond(+match[3]!));
  }
  if (!truncatedAllowed) return false;
  match = /^-(\d{2})(\d{2})?$/.exec(body);
  if (match) return isMinute(+match[1]!) && (match[2] === undefined || isSecond(+match[2]!));
  match = /^--(\d{2})$/.exec(body);
  return !!match && isSecond(+match[1]!);
}

/** 4.0 TIME：可截断，截断形式不得带时区；不是完整时间戳。 */
export function isTime40(value: string): boolean {
  const { body, zone } = splitZone40(value);
  if (zone !== undefined && (body.startsWith('-') || !isZone40(zone))) return false;
  return isTimeOfDay40(body, true);
}

/** 4.0 DATE-TIME：date-noreduc 与 T 加 time-notrunc。 */
export function isDateTime40(value: string): boolean {
  const match = /^([^T]*)T(.*)$/.exec(value);
  if (!match) return false;
  const date = match[1]!;
  const dateOk = /^\d{8}$/.test(date) || /^--\d{4}$/.test(date) || /^---\d{2}$/.test(date);
  if (!dateOk || !isDate40(date)) return false;
  const { body, zone } = splitZone40(match[2]!);
  if (zone !== undefined && !isZone40(zone)) return false;
  return isTimeOfDay40(body, false);
}

/** 4.0 TIMESTAMP：完整日期与完整时间，用于 REV。 */
export function isTimestamp40(value: string): boolean {
  const match = /^(\d{8})T(\d{2})(\d{2})(\d{2})(Z|[+-]\d{2}(\d{2})?)?$/.exec(value);
  if (!match) return false;
  return isDate40(match[1]!) && isHour(+match[2]!) && isMinute(+match[3]!) &&
    isSecond(+match[4]!) && (match[5] === undefined || isZone40(match[5]));
}

/** 4.0 DATE-AND-OR-TIME：DATE-TIME、DATE，或 "T" 加 TIME。 */
export function isDateAndOrTime40(value: string): boolean {
  if (isDateTime40(value) || isDate40(value)) return true;
  return value.startsWith('T') && isTime40(value.slice(1));
}

/** 3.0 DATE：RFC 2425 §5.8.4 的完全日期，连字符可各自省略。 */
export function isDate30(value: string): boolean {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value);
  return !!match && isMonth(+match[2]!) && isDay(+match[2]!, +match[3]!, +match[1]!);
}

/**
 * 3.0 DATE-TIME：RFC 2425 §5.8.4；秒必需，小数分隔符可为逗号或点。
 * 时区可以是 Z、省略，或基本/扩展写法的 ±hh[:]mm，其小时与分钟同样要查范围。
 */
export function isDateTime30(value: string): boolean {
  const match =
    /^(\d{4}-?\d{2}-?\d{2})T(\d{2}):?(\d{2}):?(\d{2})(?:[.,]\d+)?(Z|[+-]\d{2}:?\d{2})?$/
      .exec(value);
  if (!match) return false;
  const zone = match[5];
  return isDate30(match[1]!) && isHour(+match[2]!) && isMinute(+match[3]!) &&
    isSecond(+match[4]!) && (zone === undefined || zone === 'Z' || isUtcOffset(zone, '3.0'));
}

function isOffsetBody(hour: string, minute: string | undefined): boolean {
  return isHour(+hour) && (minute === undefined || isMinute(+minute));
}

/**
 * UTC-OFFSET：4.0 为带符号小时加可选分钟（无冒号，RFC 6350 §4.7）。
 * 3.0 的 ABNF 要求冒号，这里同时接受基本格式以免误拒常见写法。
 */
export function isUtcOffset(value: string, version: '3.0' | '4.0'): boolean {
  const match = version === '4.0'
    ? /^[+-](\d{2})(\d{2})?$/.exec(value)
    : /^[+-](\d{2}):?(\d{2})$/.exec(value);
  return !!match && isOffsetBody(match[1]!, match[2]);
}

/** 4.0 LANGUAGE-TAG：RFC 5646 §2.1 的简化形式。 */
export function isLanguageTag(value: string): boolean {
  return /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(value);
}

/** 值里的 "\," 与 "\;" 是 vCard 转义；URI 本身不定义反斜线转义。 */
function unescapeDelimiters(value: string): string {
  return value.replace(/\\([,;])/g, '$1');
}

function hasBadCharacters(value: string): boolean {
  return /[\u0000-\u0020\u007f]/.test(value) || /[<>"{}|\\^`]/.test(value);
}

function hasBadPercentEncoding(value: string): boolean {
  return /%(?![0-9A-Fa-f]{2})/.test(value);
}

/** 绝对 URI 检查：要求 scheme，拒绝空白、控制字符、禁用字符和残缺百分号编码。 */
export function isUri(value: string): boolean {
  const text = unescapeDelimiters(value);
  if (!text || hasBadCharacters(text) || hasBadPercentEncoding(text)) return false;
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(text);
}

/** 3.0 float-value：可以带符号，禁止科学计数法（RFC 2425 §5.8.4）。 */
export function isFloat30(value: string): boolean {
  return /^[+-]?\d+(?:\.\d+)?$/.test(value);
}

/** 3.0 GEO：两个 float 值以分号分隔（RFC 2426 §3.4.2）。 */
export function isGeo30(segments: readonly string[]): boolean {
  return segments.length === 2 && segments.every(segment => isFloat30(segment));
}

/**
 * BASE64 binary-value：字符集、四字符 quantum 长度与尾部填充结构
 * （RFC 2045 §6.8）。不解码内容，也不声称理解密钥或图像语义。
 */
export function isBase64(value: string): boolean {
  if (value === '' || value.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]*={0,2}$/.test(value);
}
