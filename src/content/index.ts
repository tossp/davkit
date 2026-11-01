import { Buffer } from 'node:buffer';

/** Internal, lossless content-line representation; not a semantic validator. */
export interface ContentLine {
  readonly start: number;
  end: number;
  text: string;
  ending: string;
}

export interface Property {
  readonly line: ContentLine;
  readonly name: string;
  readonly prefix: string;
  readonly value: string;
  readonly parameters: ReadonlyMap<string, readonly string[]>;
}

export interface Component {
  readonly name: string;
  readonly begin: ContentLine;
  end: ContentLine;
  readonly properties: Property[];
  readonly children: Component[];
}

export interface Document {
  readonly raw: string;
  readonly newline: string;
  readonly root: Component;
}

function splitOutsideQuotes(text: string, separator: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    if (text[i] === separator && !quoted) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  if (quoted) throw new Error('Unterminated content-line parameter quote');
  parts.push(text.slice(start));
  return parts;
}

function parseProperty(line: ContentLine): Property {
  // Only the header uses quoted strings. Quotes in a TEXT value are literal.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.text.length; i++) {
    if (line.text[i] === '"') quoted = !quoted;
    if (line.text[i] === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) throw new Error('Content line has no unquoted value delimiter');
  const prefix = line.text.slice(0, colon);
  const [identifier, ...parameters] = splitOutsideQuotes(prefix, ';');
  if (!identifier || !/^(?:[\w-]+\.)?[\w-]+$/.test(identifier)) {
    throw new Error('Invalid content-line property name');
  }
  const parsed = new Map<string, string[]>();
  for (const parameter of parameters) {
    const equals = parameter.indexOf('=');
    if (equals < 1) throw new Error('Unsupported content-line parameter syntax');
    const key = parameter.slice(0, equals).toUpperCase();
    const value = parameter.slice(equals + 1);
    if (!/^[\w-]+$/.test(key)) throw new Error('Invalid parameter name');
    const values = parsed.get(key) ?? [];
    values.push(...splitOutsideQuotes(value, ',').map(part =>
      part.startsWith('"') && part.endsWith('"') ? part.slice(1, -1) : part));
    parsed.set(key, values);
  }
  return {
    line,
    name: identifier.slice(identifier.lastIndexOf('.') + 1).toUpperCase(),
    prefix,
    value: line.text.slice(colon + 1),
    parameters: parsed,
  };
}

export function parsePropertyLine(text: string): Property {
  if (/[\r\n]/.test(text)) throw new Error('Expected one unfolded property line');
  const property = parseProperty({ start: 0, end: text.length, text, ending: '' });
  if (property.name === 'BEGIN' || property.name === 'END') {
    throw new Error('A property cannot be a component boundary');
  }
  return property;
}

function readLines(raw: string): ContentLine[] {
  const lines: ContentLine[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const lf = raw.indexOf('\n', offset);
    const end = lf < 0 ? raw.length : lf + 1;
    const ending = lf < 0 ? '' : raw[lf - 1] === '\r' ? '\r\n' : '\n';
    const text = raw.slice(offset, end - ending.length);
    if (text.includes('\r')) throw new Error('Bare CR in content line is unsupported');
    if (/^[ \t]/.test(text)) {
      const previous = lines.at(-1);
      if (!previous || previous.text === '') throw new Error('Orphan folded content line');
      previous.text += text.slice(1);
      previous.end = end;
      previous.ending = ending;
    } else {
      lines.push({ start: offset, end, text, ending });
    }
    offset = end;
  }
  return lines;
}

export function parseDocument(raw: string, rootName: string): Document {
  const lines = readLines(raw);
  const roots: Component[] = [];
  const stack: Component[] = [];
  for (const line of lines) {
    if (line.text === '') continue;
    const property = parseProperty(line);
    if (property.name === 'BEGIN') {
      if (property.prefix.toUpperCase() !== 'BEGIN' || !/^[\w-]+$/.test(property.value)) {
        throw new Error('Invalid component boundary');
      }
      const component: Component = {
        name: property.value.toUpperCase(), begin: line, end: line, properties: [], children: [],
      };
      const parent = stack.at(-1);
      if (parent) parent.children.push(component);
      else roots.push(component);
      stack.push(component);
    } else if (property.name === 'END') {
      const component = stack.pop();
      if (property.prefix.toUpperCase() !== 'END' ||
          !component || component.name !== property.value.toUpperCase()) {
        throw new Error('Mismatched component boundary');
      }
      component.end = line;
    } else {
      const component = stack.at(-1);
      if (!component) throw new Error('Property outside a component');
      component.properties.push(property);
    }
  }
  if (stack.length !== 0) throw new Error('Unclosed component');
  const root = roots[0];
  if (roots.length !== 1 || !root || root.name !== rootName) {
    throw new Error(`Expected exactly one ${rootName} resource`);
  }
  return { raw, root, newline: lines.find(line => line.ending)?.ending ?? '\r\n' };
}

export function properties(component: Component, name: string): Property[] {
  return component.properties.filter(property => property.name === name);
}

export function singleProperty(component: Component, name: string): Property {
  const matches = properties(component, name);
  const property = matches[0];
  if (matches.length !== 1 || !property) {
    throw new Error(`Expected exactly one ${name} property`);
  }
  return property;
}

export function assertTextProperty(property: Property): void {
  if (property.parameters.has('ENCODING')) {
    throw new Error(`Unsupported legacy ENCODING on ${property.name}`);
  }
  const charset = property.parameters.get('CHARSET');
  if (charset && (charset.length !== 1 || charset[0]?.toUpperCase() !== 'UTF-8')) {
    throw new Error(`Unsupported CHARSET on ${property.name}`);
  }
  const value = property.parameters.get('VALUE');
  if (value && (value.length !== 1 || value[0]?.toUpperCase() !== 'TEXT')) {
    throw new Error(`Unsupported non-TEXT VALUE on ${property.name}`);
  }
}

export function decodeText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_, escaped: string) =>
    escaped === 'n' || escaped === 'N' ? '\n' : escaped);
}

export function escapeText(value: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new Error('Unsupported control character in TEXT');
  }
  return value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;').replace(/,/g, '\\,');
}

export function foldLine(text: string, newline: string): string {
  const parts: string[] = [];
  let part = '';
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) throw new Error('Invalid Unicode in TEXT');
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > 75) {
      parts.push(part);
      part = ' ';
      bytes = 1;
    }
    part += character;
    bytes += size;
  }
  parts.push(part);
  return parts.join(newline);
}

export function replaceText(document: Document, property: Property, value: string): string {
  assertTextProperty(property);
  const { line } = property;
  const edited = foldLine(`${property.prefix}:${escapeText(value)}`, line.ending || document.newline);
  return document.raw.slice(0, line.start) + edited + line.ending +
    document.raw.slice(line.end);
}
