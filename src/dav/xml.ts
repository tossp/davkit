import { DOMParser } from '@xmldom/xmldom';
import type { Element } from '@xmldom/xmldom';
import { DavError, DavProtocolError } from './errors.js';

export const DAV = 'DAV:';
export const CALDAV = 'urn:ietf:params:xml:ns:caldav';
export const CARDDAV = 'urn:ietf:params:xml:ns:carddav';

export interface DavResponse {
  href: string;
  properties: Element[];
}

export function parseMultistatus(xml: string, method: string): DavResponse[] {
  let root: Element;
  try {
    const document = new DOMParser({
      onError() { throw new Error('Invalid XML'); },
    }).parseFromString(xml, 'application/xml');
    root = document.documentElement!;
  } catch {
    // Parser diagnostics can contain calendar/contact data; do not expose them.
    throw new DavProtocolError('Invalid DAV XML response');
  }
  if (root.namespaceURI !== DAV || root.localName !== 'multistatus') {
    throw new DavProtocolError('Expected DAV multistatus');
  }
  return children(root, DAV, 'response').map((response) => {
    const href = child(response, DAV, 'href')?.textContent?.trim();
    if (!href) throw new DavProtocolError('Missing DAV response href');
    const status = child(response, DAV, 'status');
    if (status) {
      const code = statusCode(status);
      if (code < 200 || code >= 300) throw new DavError(code, method);
    }
    const properties: Element[] = [];
    for (const propstat of children(response, DAV, 'propstat')) {
      const status = child(propstat, DAV, 'status');
      if (!status) throw new DavProtocolError('Missing DAV propstat status');
      if (statusCode(status) !== 200) continue;
      const prop = child(propstat, DAV, 'prop');
      if (!prop) throw new DavProtocolError('Missing DAV propstat properties');
      properties.push(...Array.from(prop.childNodes)
        .filter((node): node is Element => node.nodeType === 1));
    }
    return { href, properties };
  });
}

export function property(properties: Element[], namespace: string, name: string): Element | undefined {
  return properties.find((element) => element.namespaceURI === namespace && element.localName === name);
}

export function children(parent: Element, namespace: string, name: string): Element[] {
  return Array.from(parent.childNodes).filter((node): node is Element =>
    node.nodeType === 1 && (node as Element).namespaceURI === namespace &&
    (node as Element).localName === name);
}

export function child(parent: Element, namespace: string, name: string): Element | undefined {
  return children(parent, namespace, name)[0];
}

function statusCode(element: Element): number {
  const match = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:\s|$)/.exec(element.textContent?.trim() ?? '');
  if (!match) throw new DavProtocolError('Invalid DAV status');
  return Number(match[1]);
}
