import { parseDocument, replaceText, singleProperty } from '../content/index.js';

/** Edit the single card's FN display name, never its structured N property. */
export function updateContactName(raw: string, name: string): string {
  const document = parseDocument(raw, 'VCARD');
  const version = singleProperty(document.root, 'VERSION');
  if (version.value !== '3.0' && version.value !== '4.0') {
    throw new Error('Only vCard 3.0 and 4.0 are supported');
  }
  return replaceText(document, singleProperty(document.root, 'FN'), name);
}
