/** Supported resource versions; this API is not a complete vCard validator. */
export type ContactVersion = '3.0' | '4.0';

export interface ContactProperty {
  /** Uppercase base name, independent of group and parameters. */
  readonly name: string;
  /** Original group spelling; absent for ungrouped properties. */
  readonly group?: string;
  /** Uppercase keys, ordered list items; quotes removed, RFC 6868 decoded in 4.0 only. */
  readonly parameters: ReadonlyMap<string, readonly string[]>;
  /** Unfolded value, with all original escaping and structure intact. */
  readonly rawValue: string;
  /** Scalar TEXT decoded, or URI/phone-number unchanged; absent for opaque/structured/list values. */
  readonly value?: string;
}

export interface Contact {
  readonly version: ContactVersion;
  /** Absent when the resource has no UID; a present UID must be nonempty and unique. */
  readonly uid?: string;
  /** First FN; 3.0 requires exactly one, 4.0 permits multiple. */
  readonly name: string;
  readonly raw: string;
  /** All properties, including VERSION and UID, in source order; excludes BEGIN/END. */
  readonly properties: readonly ContactProperty[];
}

export interface BuildContactOptions {
  readonly name: string;
  /** A TEXT identity; generated with randomUUID() when omitted. */
  readonly uid?: string;
  readonly version?: ContactVersion;
  /** Unfolded raw property lines; FN, UID, VERSION and boundaries are reserved. */
  readonly properties?: readonly string[];
}

export interface UpdateContactOptions {
  /** Replace the first FN, retaining its original group and parameters. */
  readonly name?: string;
  /** Replace entire base-name groups, preserving input order within each group. */
  readonly properties?: readonly string[];
  /** Case-insensitive base names only, not grouped identifiers or parameter selectors. */
  readonly removeProperties?: readonly string[];
}
