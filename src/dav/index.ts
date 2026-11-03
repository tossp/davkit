import { Buffer } from 'node:buffer';
import { DavConflictError, DavError, DavProtocolError } from './errors.js';
import { CALDAV, CARDDAV, DAV, child, children, parseMultistatus, property } from './xml.js';
import type { DavResponse } from './xml.js';
import { hasExactContactUid, hasExactUid, queryFilter } from './query.js';
import type { DavQueryOptions } from './query.js';

export type { DavComponent, DavQueryOptions } from './query.js';

export { DavConflictError, DavError, DavProtocolError } from './errors.js';

export type DavKind = 'calendar' | 'addressbook';

export interface DavClientOptions {
  baseUrl: string;
  basicAuth?: { username: string; password: string };
  fetch?: typeof globalThis.fetch;
}

export interface DavCollection {
  url: string;
  displayName: string;
  components: string[];
}

export interface DavResource {
  url: string;
  etag: string | null;
  contentType: string | null;
  /** GET response text, or XML-decoded REPORT data with normalized line endings. */
  data: string;
}

/** No network requests occur until a method is called. */
export class DavClient {
  readonly #base: URL;
  readonly #authorization: string | undefined;
  readonly #fetch: typeof globalThis.fetch;

  constructor(options: DavClientOptions) {
    this.#base = new URL(options.baseUrl);
    this.#resolve(options.baseUrl);
    if (options.basicAuth) {
      const { username, password } = options.basicAuth;
      if (username.includes(':')) throw new TypeError('Basic username cannot contain a colon');
      this.#authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    }
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async discover(kind: DavKind): Promise<DavCollection[]> {
    const namespace = kind === 'calendar' ? CALDAV : CARDDAV;
    const homeName = kind === 'calendar' ? 'calendar-home-set' : 'addressbook-home-set';
    const typeName = kind === 'calendar' ? 'calendar' : 'addressbook';
    if (kind !== 'calendar' && kind !== 'addressbook') throw new TypeError('Invalid DAV kind');
    const metadata = `<d:displayname/><d:resourcetype/><c:supported-calendar-component-set xmlns:c="${CALDAV}"/>`;
    const endpoint = await this.#propfind(this.#base.href, '0',
      `<d:current-user-principal/><x:${homeName} xmlns:x="${namespace}"/>${metadata}`);
    const direct = this.#collections(endpoint, namespace, typeName);
    if (direct.length) return direct;
    let home = this.#discoveryHref(endpoint, namespace, homeName);
    if (!home) {
      const principal = this.#discoveryHref(endpoint, DAV, 'current-user-principal');
      if (principal) {
        const homeResponse = await this.#propfind(principal, '0', `<x:${homeName} xmlns:x="${namespace}"/>`);
        home = this.#discoveryHref(homeResponse, namespace, homeName);
        if (!home) throw new DavProtocolError(`Missing DAV ${homeName}`);
      }
    }
    // Only list the supplied endpoint when it provides no discovery references.
    // Do not probe root, well-known URLs, provider paths, or recover HTTP errors.
    const result = await this.#propfind(home ?? this.#base.href, '1', metadata);
    return this.#collections(result, namespace, typeName);
  }

  #collections(result: { responses: DavResponse[]; url: string }, namespace: string, typeName: string): DavCollection[] {
    const collections = new Map<string, DavCollection>();
    for (const response of result.responses) {
      const type = property(response.properties, DAV, 'resourcetype');
      if (!type || !child(type, namespace, typeName)) continue;
      const url = this.#resolve(response.href, result.url);
      const supported = property(response.properties, CALDAV, 'supported-calendar-component-set');
      collections.set(url, {
        url,
        displayName: property(response.properties, DAV, 'displayname')?.textContent ?? '',
        components: supported ? children(supported, CALDAV, 'comp').map((comp) => comp.getAttribute('name') ?? '') : [],
      });
    }
    return [...collections.values()];
  }

  /** REPORT data is XML-decoded; use get() before source-preserving edits. */
  async query(collectionUrl: string, kind: DavKind, options: DavQueryOptions = {}): Promise<DavResource[]> {
    const filter = queryFilter(kind, options);
    options = { ...options };
    const calendar = kind === 'calendar';
    const namespace = calendar ? CALDAV : CARDDAV;
    const report = calendar ? 'calendar-query' : 'addressbook-query';
    const dataName = calendar ? 'calendar-data' : 'address-data';
    const body = `<x:${report} xmlns:d="DAV:" xmlns:x="${namespace}">` +
      `<d:prop><d:getetag/><x:${dataName}/></d:prop>${filter}</x:${report}>`;
    const { responses, url } = await this.#multistatus('REPORT', collectionUrl, '1', body);
    const resources = responses.map((response) => {
      const data = property(response.properties, namespace, dataName);
      if (!data) throw new DavProtocolError('Missing DAV resource data');
      return {
        url: this.#resolve(response.href, url),
        etag: property(response.properties, DAV, 'getetag')?.textContent ?? null,
        contentType: calendar ? 'text/calendar; charset=utf-8' : 'text/vcard; charset=utf-8',
        data: data.textContent ?? '',
      };
    });
    // Validate every response before filtering, so a later failed resource
    // cannot be hidden by an earlier matching UID.
    const uid = options.uid;
    if (uid === undefined) return resources;
    return resources.filter(resource => calendar
      ? hasExactUid(resource.data, options.component ?? 'VEVENT', uid)
      : hasExactContactUid(resource.data, uid));
  }

  /** Read resource text directly, without XML line-ending normalization. */
  async get(url: string): Promise<DavResource> {
    const response = await this.#request('GET', url, {}, undefined, [200]);
    return {
      url: response.url || this.#resolve(url),
      etag: response.headers.get('etag'),
      contentType: response.headers.get('content-type'),
      data: await this.#text(response, 'GET'),
    };
  }

  async create(url: string, data: string, contentType: string): Promise<string | null> {
    return this.#put(url, data, contentType, { 'If-None-Match': '*' });
  }

  async update(url: string, data: string, etag: string, contentType: string): Promise<string | null> {
    requireStrongEtag(etag);
    return this.#put(url, data, contentType, { 'If-Match': etag });
  }

  async delete(url: string, etag: string): Promise<void> {
    requireStrongEtag(etag);
    const response = await this.#request('DELETE', url, { 'If-Match': etag }, undefined, [200, 204]);
    await this.#discard(response);
  }

  async #put(url: string, data: string, contentType: string, conditions: Record<string, string>): Promise<string | null> {
    const response = await this.#request('PUT', url, { ...conditions, 'Content-Type': contentType }, data, [200, 201, 204]);
    await this.#discard(response);
    return response.headers.get('etag');
  }

  #propfind(url: string, depth: string, properties: string) {
    return this.#multistatus('PROPFIND', url, depth,
      `<d:propfind xmlns:d="DAV:"><d:prop>${properties}</d:prop></d:propfind>`);
  }

  async #multistatus(method: string, target: string, depth: string, body: string) {
    const response = await this.#request(method, target, { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' }, body, [207]);
    return { responses: parseMultistatus(await this.#text(response, method), method), url: response.url || this.#resolve(target) };
  }

  #discoveryHref(result: { responses: DavResponse[]; url: string }, namespace: string, name: string): string | undefined {
    for (const response of result.responses) {
      const prop = property(response.properties, namespace, name);
      const href = prop && child(prop, DAV, 'href')?.textContent?.trim();
      if (href) return this.#resolve(href, result.url);
    }
    return undefined;
  }

  #resolve(reference: string, base = this.#base.href): string {
    const url = new URL(reference, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== this.#base.origin ||
      url.username || url.password || url.hash) {
      throw new TypeError('DAV URL must be HTTP(S), same-origin, and contain no credentials or fragment');
    }
    return url.href;
  }

  async #request(method: string, target: string, headers: Record<string, string>, body: string | undefined, accepted: number[]): Promise<Response> {
    const url = this.#resolve(target);
    const requestHeaders = new Headers(headers);
    if (this.#authorization) requestHeaders.set('Authorization', this.#authorization);
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method, headers: requestHeaders, ...(body === undefined ? {} : { body }),
        redirect: 'manual', signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new DavError(null, method);
    }
    if (!accepted.includes(response.status)) {
      await this.#discard(response);
      if (response.status === 412) throw new DavConflictError(method);
      throw new DavError(response.status, method);
    }
    return response;
  }

  async #text(response: Response, method: string): Promise<string> {
    try {
      return await response.text();
    } catch {
      throw new DavError(null, method, `DAV ${method} response body failed`);
    }
  }

  async #discard(response: Response): Promise<void> {
    try {
      await response.body?.cancel();
    } catch {
      // Cleanup must not replace a known HTTP status or a successful write.
    }
  }
}

function requireStrongEtag(etag: string): void {
  const match = typeof etag === 'string' && /^"[\x21\x23-\x7e\x80-\xff]*"$/.exec(etag);
  // Compare the full match because JavaScript's $ can precede a final newline.
  if (!match || match[0] !== etag) throw new TypeError('Conditional writes require a single strong ETag');
}
