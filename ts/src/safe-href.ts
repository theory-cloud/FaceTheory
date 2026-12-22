/**
 * The one navigable-href policy FaceTheory uses for host-supplied links.
 *
 * Why this is one module instead of a copy per surface: `safeMetadataHref`
 * (stitch-admin) and `safeNavHref` (stitch-shell) used to keep separate
 * instances of the same three-line check, and one Svelte component kept an
 * inline third copy. A policy that decides whether a host value becomes an
 * `<a href>` is not a place for three implementations to drift apart — an
 * adapter that accepts one hostile value and refuses it in the other two is a
 * parity break with a security consequence.
 *
 * What the policy decides:
 *
 *   - Only `http:`, `https:` and relative values survive. `javascript:`,
 *     `data:`, `vbscript:`, protocol-relative-to-another-scheme oddities and
 *     anything that will not parse are omitted, so the adapter renders inert
 *     text instead of a navigable anchor.
 *   - **Character references are decoded first, the way a browser decodes them
 *     when it parses the attribute.** `&#106;avascript:alert(1)`,
 *     `&#x6a;avascript:…`, `&colon;` and `&Tab;javascript:` all reach the DOM as
 *     a script URL when the markup is parsed, even though the raw string looks
 *     relative to a URL parser. Escaping is not a defence here: the browser
 *     un-escapes. The decision therefore has to be made on what the browser
 *     will actually navigate to.
 *   - **Invisible characters are stripped for the decision**, because the URL
 *     parser strips them too: C0 controls, DEL, C1 controls, tab/newline/CR and
 *     the ASCII whitespace a scheme can hide behind.
 *   - Decoding happens exactly once, matching the HTML parser: decoding twice
 *     would reject values a browser would never treat as a scheme.
 *
 * The check is deliberately made against both readings of the value. If the
 * raw string and the browser's decoded reading disagree about whether the value
 * is navigable, the value is refused — a disagreement is exactly the shape of
 * an obfuscation attempt.
 */
const SAFE_HREF_BASE = 'https://facetheory.invalid';

/**
 * Named character references that can change the scheme a value resolves to.
 *
 * Only the ones that can build or hide a scheme are listed; the rest decode to
 * characters that cannot make a relative value absolute. Names are matched
 * case-insensitively, which is stricter than the HTML parser: a value that
 * would only be dangerous if a browser were more permissive gets refused.
 */
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  colon: ':',
  tab: '\t',
  newline: '\n',
  period: '.',
  sol: '/',
  bsol: '\\',
  quest: '?',
  equals: '=',
  num: '#',
  percnt: '%',
  amp: '&',
};

const CHARACTER_REFERENCE =
  /&(?:#(\d+);?|#[xX]([0-9a-fA-F]+);?|([A-Za-z][A-Za-z0-9]*);?)/g;

/**
 * Code points removed before the decision: C0 controls, DEL, C1 controls and
 * ASCII whitespace. The URL parser drops tab/newline/CR anywhere and trims the
 * ends, so a scheme can hide behind them; removing every ASCII space here is
 * stricter than a browser, and only the decision uses this form.
 */
const INVISIBLE_CHARACTERS = /[\u0000-\u0020\u007F-\u009F]/g;

/**
 * Decodes the character references a browser would decode when parsing the
 * attribute value, in one pass.
 */
export function decodeHrefCharacterReferences(value: string): string {
  return value.replace(
    CHARACTER_REFERENCE,
    (match, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (decimal !== undefined) return codePointFromText(decimal, 10, match);
      if (hex !== undefined) return codePointFromText(hex, 16, match);
      const named = name === undefined
        ? undefined
        : NAMED_REFERENCES[name.toLowerCase()];
      return named ?? match;
    },
  );
}

function codePointFromText(
  digits: string,
  radix: 10 | 16,
  fallback: string,
): string {
  const codePoint = Number.parseInt(digits, radix);
  if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
    return fallback;
  }
  return String.fromCodePoint(codePoint);
}

/**
 * The value a browser would navigate to, as far as the scheme decision cares:
 * character references decoded and invisible characters removed.
 */
export function normalizeHrefForInspection(value: string): string {
  return decodeHrefCharacterReferences(value).replace(
    INVISIBLE_CHARACTERS,
    '',
  );
}

/** True when `candidate` resolves to an `http:` or `https:` URL. */
export function isHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate, SAFE_HREF_BASE);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Returns the href to render, or `undefined` when the value must not become a
 * navigable link.
 *
 * The returned string is always the trimmed host value; the *decision* is made
 * on the browser's own reading of it (see the module header).
 */
export function resolveSafeHref(
  href: string | null | undefined,
): string | undefined {
  const value = String(href ?? '').trim();
  if (value === '') return undefined;
  const inspected = normalizeHrefForInspection(value);
  if (inspected === '') return undefined;
  if (!isHttpUrl(value)) return undefined;
  if (!isHttpUrl(inspected)) return undefined;
  return value;
}
