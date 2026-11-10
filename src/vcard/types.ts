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
  /** Decoded N/ADR/ORG components; no padding or truncation. N/ADR retain comma lists
   * within each semicolon component; ORG components each contain one scalar string.
   * Absent for unsupported encoding, malformed escapes or non-TEXT VALUE; rawValue/value stay unchanged.
   */
  readonly components?: readonly (readonly string[])[];
  /** Decoded NICKNAME/CATEGORIES comma items, retaining empty and trailing items.
   * Absent for unsupported encoding, malformed escapes or non-TEXT VALUE.
   */
  readonly items?: readonly string[];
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

/** Only the first occurrence in source order is selected, irrespective of group/TYPE/PREF.
 * Undefined leaves it alone; null deletes it; a value replaces it or inserts before END.
 * All existing parameters/group spelling survive; later occurrences remain byte-identical.
 * Identical logical lines retain their original physical folding.
 * Encoded targets and unsupported VALUE declarations reject even deletion (use whole-group
 * removal for opaque data). No REV changes or implicit TEL URI/phone conversion.
 */
export interface FirstContactProperties {
  readonly email?: string | null;
  /** Existing VALUE wins; defaults to phone-number in 3.0, URI in 4.0. URI/phone inputs
   * are literal single-line values; explicit VALUE=text uses TEXT escaping.
   */
  readonly tel?: string | null;
  /** Explicit nonempty array of organization/unit TEXT components; [''] writes ORG:.
   * Each string is escaped independently, then joined with semicolons.
   */
  readonly org?: readonly string[] | null;
  readonly note?: string | null;
}

export interface UpdateContactOptions {
  /** Replace the first FN, retaining its original group and parameters. */
  readonly name?: string;
  /** First EMAIL/TEL/ORG/NOTE only; conflicts with properties/removeProperties on that base name. */
  readonly firstProperties?: FirstContactProperties;
  /** Replace entire base-name groups, preserving input order within each group. */
  readonly properties?: readonly string[];
  /** Case-insensitive base names only, not grouped identifiers or parameter selectors. */
  readonly removeProperties?: readonly string[];
}
