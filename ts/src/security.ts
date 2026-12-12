import { randomBytes } from 'node:crypto';

import {
  decodeHtmlAttributeValue,
  equalsAsciiCaseInsensitive,
  findInlineEventAttribute,
  hasHtmlAttribute,
  hasInlineScriptBody,
  htmlStartsWithAsciiCaseInsensitive,
  isHtmlEndTagBoundary,
  readHtmlAttributeValue,
  scanHtmlStartTags,
  type HtmlStartTag,
} from './html-tokenizer.js';
import type { FaceCspPolicy } from './types.js';

/**
 * Generates a CSP nonce suitable for `script-src 'nonce-...'` and `style-src 'nonce-...'`.
 *
 * Notes:
 * - Use per-request nonces only for per-request HTML (SSR). Do not bake per-request nonces into cached HTML (SSG/ISR),
 *   unless your CSP header can be made to match the cached nonce value.
 */
export function createCspNonce(bytes = 16): string {
  const size = Math.max(1, Math.trunc(Number(bytes)));
  return randomBytes(size).toString('base64');
}

/**
 * Options for constructing FaceTheory's strict CSP header, including the per-response
 * nonce and bounded directive extensions.
 */
export interface StrictCspHeaderOptions {
  /**
   * Optional nonce for callers that intentionally allow FaceTheory-owned
   * nonced inline tags. The strict default omits this so the header remains a
   * no-inline baseline for external hydration contracts.
   */
  cspNonce?: string | null;
  /**
   * Add source expressions to FaceTheory's canonical directives or append new
   * directives. Values are individual CSP tokens; never include
   * `'unsafe-inline'` or `'unsafe-eval'`.
   */
  directives?: StrictCspDirectiveExtensions;
}

/**
 * Single CSP source expression accepted as an extension value after unsafe token and
 * injection checks.
 */
export type StrictCspDirectiveValue = string;
/**
 * One or more CSP source expressions for a directive extension.
 */
export type StrictCspDirectiveValues =
  | StrictCspDirectiveValue
  | readonly StrictCspDirectiveValue[];
/**
 * Map of CSP directive names to additional source expressions appended to FaceTheory's
 * strict same-origin defaults.
 */
export type StrictCspDirectiveExtensions = Record<
  string,
  StrictCspDirectiveValues | null | undefined
>;

/**
 * Options for whole-document strict CSP validation, including the expected request
 * nonce for nonce-carried JSON-LD head scripts.
 */
export interface StrictCspDocumentValidationOptions {
  policy?: FaceCspPolicy | undefined;
  /**
   * Optional nonce expected on nonce-carried JSON-LD scripts in `<head>`.
   * FaceTheory's runtime already validates structured head tags against the
   * request nonce; this option lets standalone callers get the same exact check.
   */
  cspNonce?: string | null;
}

const STRICT_CSP_DIRECTIVES: Array<[name: string, values: string[]]> = [
  ['default-src', ["'self'"]],
  ['base-uri', ["'self'"]],
  ['object-src', ["'none'"]],
  ['frame-ancestors', ["'none'"]],
  ['script-src', ["'self'"]],
  ['style-src', ["'self'"]],
  ['img-src', ["'self'", 'data:']],
  ['font-src', ["'self'"]],
  ['connect-src', ["'self'"]],
  ['form-action', ["'self'"]],
];

const SCRIPT_TAG_NAME = 'script';

/**
 * Builds FaceTheory's canonical strict CSP header value.
 *
 * The default is same-origin and no-inline: it never emits
 * `'unsafe-inline'` or `'unsafe-eval'`. Header attachment stays explicit so
 * hosts can decide which Face responses should receive the policy.
 */
export function buildStrictCspHeader(
  options: StrictCspHeaderOptions = {},
): string {
  const nonce = normalizeCspNonce(options.cspNonce ?? null);
  const extensions = normalizeStrictCspDirectiveExtensions(options.directives);
  const emitted = new Set<string>();

  const baseDirectives = STRICT_CSP_DIRECTIVES.map(([name, baseValues]) => {
    const values = [...baseValues];
    if ((name === 'script-src' || name === 'style-src') && nonce) {
      values.push(`'nonce-${nonce}'`);
    }
    appendUniqueValues(values, extensions.get(name) ?? []);
    emitted.add(name);
    return formatCspDirective(name, values);
  });

  const extensionDirectives = [...extensions.entries()]
    .filter(([name]) => !emitted.has(name))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, values]) => formatCspDirective(name, values));

  return [...baseDirectives, ...extensionDirectives].join('; ');
}

/**
 * Returns whether a policy requires whole-document validation beyond the
 * structured head validation path.
 */
export function requiresStrictCspDocumentValidation(
  policy: FaceCspPolicy | undefined,
): boolean {
  return policy?.inlineScripts === false || policy?.inlineStyles === false;
}

/**
 * Validates a rendered HTML document against FaceTheory's strict no-inline
 * CSP policy surface. This is deliberately deterministic and fail-closed; it
 * catches raw body output that the structured head primitive cannot see.
 */
export function validateStrictCspDocument(
  html: string,
  options: StrictCspDocumentValidationOptions = {},
): void {
  const policy = options.policy;
  if (!requiresStrictCspDocumentValidation(policy)) return;

  const documentHtml = String(html ?? '');

  if (policy?.inlineScripts === false) {
    validateNoInlineScriptElements(documentHtml, options.cspNonce ?? null);
  }
  if (policy?.inlineStyles === false) {
    validateNoInlineStyleElements(documentHtml);
  }

  validateNoUnsafeAttributes(documentHtml, policy);
}

function normalizeCspNonce(nonce: string | null): string | null {
  if (nonce === null) return null;
  const trimmed = String(nonce).trim();
  if (!trimmed) return null;
  if (/[\s;'\r\n]/.test(trimmed)) {
    throw new Error('FaceTheory strict CSP nonce contains unsafe characters');
  }
  return trimmed;
}

function normalizeStrictCspDirectiveExtensions(
  directives: StrictCspDirectiveExtensions | undefined,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!directives) return out;

  for (const [rawName, rawValues] of Object.entries(directives)) {
    if (rawValues === undefined || rawValues === null) continue;

    const name = normalizeStrictCspDirectiveName(rawName);
    const values = Array.isArray(rawValues) ? rawValues : [rawValues];
    if (values.length === 0) {
      throw new Error(
        `FaceTheory strict CSP directive "${name}" must include at least one value`,
      );
    }

    const normalizedValues = values.map((value) =>
      normalizeStrictCspDirectiveValue(name, value),
    );
    const existing = out.get(name) ?? [];
    appendUniqueValues(existing, normalizedValues);
    out.set(name, existing);
  }

  return out;
}

function normalizeStrictCspDirectiveName(name: string): string {
  const normalized = String(name ?? '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(normalized)) {
    throw new Error(
      `FaceTheory strict CSP directive name is invalid: "${String(name)}"`,
    );
  }
  return normalized;
}

function normalizeStrictCspDirectiveValue(
  directiveName: string,
  value: string,
): string {
  const normalized = String(value ?? '').trim();
  if (!normalized) {
    throw new Error(
      `FaceTheory strict CSP directive "${directiveName}" contains an empty value`,
    );
  }
  if (/[\s;,]/.test(normalized)) {
    throw new Error(
      `FaceTheory strict CSP directive "${directiveName}" values must be individual CSP tokens without whitespace, commas, or semicolons`,
    );
  }

  const lowerValue = normalized.toLowerCase();
  if (lowerValue === "'unsafe-inline'" || lowerValue === 'unsafe-inline') {
    throw new Error(
      `FaceTheory strict CSP rejects 'unsafe-inline' in ${directiveName}; use external assets or FaceTheory-owned request nonces instead`,
    );
  }
  if (lowerValue === "'unsafe-eval'" || lowerValue === 'unsafe-eval') {
    throw new Error(
      `FaceTheory strict CSP rejects 'unsafe-eval' in ${directiveName}; remove eval-like runtime code before using the strict CSP helper`,
    );
  }

  return normalized;
}

function appendUniqueValues(target: string[], values: readonly string[]): void {
  for (const value of values) {
    if (!target.includes(value)) target.push(value);
  }
}

function formatCspDirective(name: string, values: readonly string[]): string {
  return `${name} ${values.join(' ')}`;
}

function validateNoInlineScriptElements(
  html: string,
  expectedNonce: string | null,
): void {
  const normalizedExpectedNonce = normalizeCspNonce(expectedNonce);
  // One validation pass shares a single tag-end resolver and a single document
  // head boundary, so script-heavy or malformed documents are validated in
  // near-linear time.
  const hasTagEnd = createHtmlTagEndResolver(html);
  let headBounds: HtmlRange | null | undefined;
  const isInsideHead = (tagStart: number): boolean => {
    if (headBounds === undefined) {
      headBounds = findDocumentHeadBounds(html, hasTagEnd);
    }
    return (
      headBounds !== null &&
      tagStart >= headBounds.start &&
      tagStart < headBounds.end
    );
  };

  for (const startTag of scanHtmlStartTags(html)) {
    const tagName = startTag.tagName.toLowerCase();
    if (tagName !== SCRIPT_TAG_NAME) continue;

    // A script element whose content an external resource supersedes is not
    // inline executable code, and refusing it refused a legitimate document: an
    // HTML `<script src="…">fallback</script>` never runs its body. Which
    // attribute makes the element external depends on the namespace it is
    // inserted in — `src` for HTML, `href`/`xlink:href` for SVG, where `src` is
    // not an attribute and `<svg><script src="…">code</script>` runs `code` — and
    // a self-closed foreign element has no body at all. What the scan still
    // refuses is the code that does run: a script element whose own content is the
    // script, other than the nonce-carried head JSON-LD data block.
    if (!hasInlineScriptBody(startTag)) continue;

    if (isNonceCarriedHeadJsonLdScript(startTag, normalizedExpectedNonce, isInsideHead)) {
      continue;
    }

    throw new Error('FaceTheory strict CSP rejects inline script tags in document');
  }
}

function validateNoInlineStyleElements(html: string): void {
  for (const startTag of scanHtmlStartTags(html)) {
    if (startTag.tagName.toLowerCase() === 'style') {
      throw new Error('FaceTheory strict CSP rejects inline style tags in document');
    }
  }
}

function validateNoUnsafeAttributes(
  html: string,
  policy: FaceCspPolicy | undefined,
): void {
  for (const startTag of scanHtmlStartTags(html)) {
    const attrs = startTag.attrs;
    if (!attrs) continue;

    if (policy?.inlineScripts === false) {
      const eventName = findInlineEventAttribute(attrs);
      if (eventName) {
        throw new Error(
          `FaceTheory strict CSP rejects inline event handler attribute "${eventName}" in document`,
        );
      }
    }

    if (policy?.inlineStyles === false && hasHtmlAttribute(attrs, 'style')) {
      throw new Error('FaceTheory strict CSP rejects inline style attributes in document');
    }
  }
}



/**
 * Returns whether a quote-aware scan starting at an index reaches an unquoted
 * `>` (a parser-valid tag end). Quoted runs are skipped as a unit, so every
 * scan is a walk over `>`/quote positions. Those positions are indexed once
 * per document and walk results are memoized at each landing point, so many
 * incomplete closing candidates cost O(log n) each instead of a suffix rescan.
 */
function createHtmlTagEndResolver(html: string): (start: number) => boolean {
  let index: { gt: number[]; dq: number[]; sq: number[] } | null = null;
  const memo = new Map<number, boolean>();

  const positionsOf = (char: string): number[] => {
    const positions: number[] = [];
    let cursor = html.indexOf(char);
    while (cursor !== -1) {
      positions.push(cursor);
      cursor = html.indexOf(char, cursor + 1);
    }
    return positions;
  };

  return (start) => {
    index ??= { gt: positionsOf('>'), dq: positionsOf('"'), sq: positionsOf("'") };
    const { gt, dq, sq } = index;
    const path: number[] = [];
    let cursor = start;
    let result: boolean;

    for (;;) {
      const known = memo.get(cursor);
      if (known !== undefined) {
        result = known;
        break;
      }
      path.push(cursor);

      const nextGt = firstPositionAtOrAfter(gt, cursor);
      const nextDq = firstPositionAtOrAfter(dq, cursor);
      const nextSq = firstPositionAtOrAfter(sq, cursor);
      const nextQuote = Math.min(nextDq, nextSq);
      if (nextGt < nextQuote) {
        result = true;
        break;
      }
      if (nextQuote === Infinity) {
        result = false;
        break;
      }

      const closingQuote = firstPositionAtOrAfter(
        nextQuote === nextDq ? dq : sq,
        nextQuote + 1,
      );
      if (closingQuote === Infinity) {
        result = false;
        break;
      }
      cursor = closingQuote + 1;
    }

    for (const visited of path) memo.set(visited, result);
    return result;
  };
}

function firstPositionAtOrAfter(positions: readonly number[], start: number): number {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((positions[mid] ?? Infinity) < start) low = mid + 1;
    else high = mid;
  }
  return positions[low] ?? Infinity;
}






function isNonceCarriedHeadJsonLdScript(
  startTag: HtmlStartTag,
  expectedNonce: string | null,
  isInsideHead: (tagStart: number) => boolean,
): boolean {
  if (hasHtmlAttribute(startTag.attrs, 'src')) return false;

  if (!isJsonLdScriptType(readHtmlAttributeValue(startTag.attrs, 'type'))) return false;

  const nonce = readHtmlAttributeValue(startTag.attrs, 'nonce');
  if (nonce === null) return false;
  // The nonce a user agent compares is the *parsed* attribute value, so a
  // character reference is resolved first: `nonce="a&#47;b"` is the nonce `a/b`,
  // which a policy naming `a/b` grants and a browser therefore runs. Comparing the
  // raw markup refused that head script and refused a legitimate document.
  // Decoding does not loosen the comparison: the decoded value is still matched
  // exactly, untrimmed, and case-sensitively against the request nonce, so a
  // value that decodes to anything the policy does not name stays refused.
  const decodedNonce = decodeHtmlAttributeValue(nonce);
  if (!decodedNonce) return false;
  if (expectedNonce && decodedNonce !== expectedNonce) return false;
  return isInsideHead(startTag.start);
}

/**
 * The one script `type` the inline-script rule allows, and the reading it gets.
 *
 * The allowance exists for FaceTheory's own nonce-carried `<head>` JSON-LD data
 * block, which the head primitive emits with exactly this `type`, so the
 * comparison is that spelling and no other: the *parsed* attribute value — a
 * browser resolves character references before any script step reads `type`, so
 * `type="application/ld&#43;json"` is `application/ld+json` and is the data block
 * the exemption is for — compared case-insensitively, untrimmed, and for
 * equality.
 *
 * Everything the comparison could otherwise let through stays out: no trim, so a
 * padded value is a different value; no prefix or suffix match, so a type that
 * merely starts with this one is not it; and no MIME parameter reading, so
 * `application/ld+json; charset=utf-8` is not the spelling FaceTheory emits. That
 * last bound is a deliberate over-strictness: such a data block carries no
 * executable content, and a caller that writes one is refused and can drop the
 * parameter. The alternative — reading `type` as a MIME essence here — would make
 * the exemption depend on parameter parsing, which is a wider allowance than the
 * primitive needs.
 */
const JSON_LD_SCRIPT_TYPE = 'application/ld+json';

function isJsonLdScriptType(rawType: string | null): boolean {
  if (rawType === null) return false;
  return equalsAsciiCaseInsensitive(decodeHtmlAttributeValue(rawType), JSON_LD_SCRIPT_TYPE);
}

interface HtmlRange {
  start: number;
  end: number;
}

function findDocumentHeadBounds(
  html: string,
  hasTagEnd: (start: number) => boolean,
): HtmlRange | null {
  let headOpenEnd: number | null = null;
  for (const startTag of scanHtmlStartTags(html)) {
    const tagName = startTag.tagName.toLowerCase();
    if (tagName === 'head') {
      headOpenEnd = startTag.end;
      break;
    }
  }
  if (headOpenEnd === null) return null;

  const headCloseStart = findClosingTagStart(html, 'head', headOpenEnd, hasTagEnd);
  if (headCloseStart === -1) return null;
  return { start: headOpenEnd, end: headCloseStart };
}

function findClosingTagStart(
  html: string,
  tagName: string,
  start: number,
  hasTagEnd: (start: number) => boolean,
): number {
  let cursor = start;
  while (cursor < html.length) {
    const closeStart = html.indexOf('</', cursor);
    if (closeStart === -1) return -1;
    const nameStart = closeStart + 2;
    const nameEnd = nameStart + tagName.length;
    if (
      htmlStartsWithAsciiCaseInsensitive(html, nameStart, tagName) &&
      // The tag-name boundary the tokenizer recognizes, so this scan and the
      // start-tag scan agree on where `</head>` ends the element.
      isHtmlEndTagBoundary(html.charCodeAt(nameEnd)) &&
      hasTagEnd(nameEnd)
    ) {
      return closeStart;
    }
    cursor = closeStart + 2;
  }
  return -1;
}
