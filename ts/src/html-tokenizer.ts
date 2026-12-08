/**
 * Browser-safe HTML start-tag and attribute scanning shared by server-side
 * strict-CSP validation and client-side SPA navigation. The scanners follow the
 * states a browser tokenizer reaches — attribute states, so a quoted `>` cannot
 * hide attributes that follow it, and the markup regions that never become tags,
 * so a comment, a CDATA section, a bogus comment, or a raw-text element body
 * cannot hide a real start tag behind inert text or be reported as one.
 */

export interface HtmlStartTag {
  attrs: string;
  end: number;
  start: number;
  tagName: string;
}

export interface HtmlAttribute {
  name: string;
  value: string | null;
}

/**
 * Finds the `>` that ends a start tag by following the attribute states a
 * browser tokenizer reaches after the tag name. Quoted attribute values are
 * skipped as a unit, so a `>` inside `title="a > b"` cannot hide attributes
 * that follow it, while a quote inside an unquoted value stays value text.
 * An unterminated quoted value falls back to the first `>` boundary so a
 * malformed tag can never stop the scan before later tags.
 */
function findHtmlStartTagEnd(html: string, from: number): number {
  let cursor = from;
  while (cursor < html.length) {
    const code = html.charCodeAt(cursor);
    // Before an attribute name the tokenizer ignores whitespace and solidus.
    if (isHtmlWhitespace(code) || code === 47) {
      cursor += 1;
      continue;
    }
    if (code === 62) return cursor;

    while (
      cursor < html.length &&
      !isHtmlAttributeNameDelimiter(html.charCodeAt(cursor))
    ) {
      cursor += 1;
    }

    cursor = skipHtmlWhitespace(html, cursor);
    if (html.charCodeAt(cursor) !== 61) continue;
    cursor = skipHtmlWhitespace(html, cursor + 1);

    const quoteCode = html.charCodeAt(cursor);
    if (quoteCode === 34 || quoteCode === 39) {
      const closingQuote = html.indexOf(html[cursor] ?? '', cursor + 1);
      if (closingQuote === -1) return html.indexOf('>', from);
      cursor = closingQuote + 1;
      continue;
    }

    // Unquoted values end at whitespace or `>`; quotes are ordinary text.
    while (cursor < html.length) {
      const valueCode = html.charCodeAt(cursor);
      if (valueCode === 62 || isHtmlWhitespace(valueCode)) break;
      cursor += 1;
    }
  }
  return -1;
}

/**
 * Element names whose content a browser tokenizes as text rather than as markup:
 * the raw-text and RCDATA elements, the elements that take the generic raw-text
 * algorithm, and `plaintext`, whose content runs to the end of the document.
 */
const RAW_TEXT_TAG_NAMES = new Set([
  'iframe',
  'noembed',
  'noframes',
  'plaintext',
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
]);

/**
 * Returns the index just past an inert markup region that begins at `index`, or
 * `null` when this `<` does not begin one. The regions follow the tokenizer
 * states a browser reaches: `<!--` starts a comment that ends at `-->`, at
 * `--!>`, or — for the two abrupt-closing forms `<!-->` and `<!--->` — at once;
 * any other `<!` (including a `<![CDATA[` section in HTML content) or a `<?` is
 * a bogus comment that ends at the first `>`; and an HTML end tag ends at its
 * own quote-aware `>`.
 * None of them produces an element, so nothing inside them is scanned as one.
 *
 * The abrupt-closing forms are load-bearing: a scanner that waited for a later
 * `-->` would treat real markup after `<!-->` as comment text and miss an active
 * attribute there.
 */
function findInertMarkupEnd(html: string, index: number): number | null {
  if (html.startsWith('<!--', index)) {
    const abruptEnd = index + 4;
    if (html[abruptEnd] === '>') return abruptEnd + 1;
    if (html[abruptEnd] === '-' && html[abruptEnd + 1] === '>') return abruptEnd + 2;
    const close = findFirstOf(html, ['-->', '--!>'], abruptEnd);
    return close === -1 ? html.length : close.index + close.length;
  }
  const next = html[index + 1];
  // In HTML content a `<![CDATA[` section is a bogus comment too, and it ends at
  // the first `>`: treating it as a `]]>`-terminated region would swallow real
  // markup that a browser creates after that `>`. The earlier terminator is the
  // safe one.
  if (next === '!') {
    const close = html.indexOf('>', index + 2);
    return close === -1 ? html.length : close + 1;
  }
  if (next === '?') {
    const close = html.indexOf('>', index + 2);
    return close === -1 ? html.length : close + 1;
  }
  if (next === '/') {
    const nameChar = html.charCodeAt(index + 2);
    if (!isAsciiAlpha(nameChar)) {
      // `</>` is a bogus comment that ends at the first `>`.
      const close = html.indexOf('>', index + 2);
      return close === -1 ? html.length : close + 1;
    }
    let nameEnd = index + 3;
    while (nameEnd < html.length && isHtmlTagNameChar(html.charCodeAt(nameEnd))) {
      nameEnd += 1;
    }
    const tagEnd = findHtmlStartTagEnd(html, nameEnd);
    return tagEnd === -1 ? html.length : tagEnd + 1;
  }
  return null;
}

/** Finds the earliest of several needles at or after `from`. */
function findFirstOf(
  html: string,
  needles: readonly string[],
  from: number,
): { index: number; length: number } | -1 {
  let best: { index: number; length: number } | -1 = -1;
  for (const needle of needles) {
    const found = html.indexOf(needle, from);
    if (found === -1) continue;
    if (best === -1 || found < best.index) best = { index: found, length: needle.length };
  }
  return best;
}

/**
 * Returns the index at which a raw-text body ends: the start of the first end tag
 * whose name matches and that a parser accepts, or the end of the document.
 */
function findRawTextEnd(html: string, from: number, tagName: string): number {
  if (tagName === 'plaintext') return html.length;

  let cursor = from;
  while (cursor < html.length) {
    const closeStart = html.indexOf('</', cursor);
    if (closeStart === -1) return html.length;

    const nameStart = closeStart + 2;
    if (
      htmlStartsWithAsciiCaseInsensitive(html, nameStart, tagName) &&
      isHtmlEndTagBoundary(html.charCodeAt(nameStart + tagName.length))
    ) {
      return closeStart;
    }
    cursor = closeStart + 2;
  }
  return html.length;
}

export function* scanHtmlStartTags(html: string): Generator<HtmlStartTag> {
  let cursor = 0;
  while (cursor < html.length) {
    const tagStart = html.indexOf('<', cursor);
    if (tagStart === -1) return;

    const inertEnd = findInertMarkupEnd(html, tagStart);
    if (inertEnd !== null) {
      cursor = inertEnd;
      continue;
    }

    const nameStart = tagStart + 1;
    const firstNameChar = html.charCodeAt(nameStart);
    if (!isAsciiAlpha(firstNameChar)) {
      cursor = nameStart;
      continue;
    }

    let nameEnd = nameStart + 1;
    while (
      nameEnd < html.length &&
      isHtmlTagNameChar(html.charCodeAt(nameEnd))
    ) {
      nameEnd += 1;
    }

    const tagEnd = findHtmlStartTagEnd(html, nameEnd);
    if (tagEnd === -1) return;

    const tagName = html.slice(nameStart, nameEnd);
    yield {
      attrs: html.slice(nameEnd, tagEnd),
      end: tagEnd + 1,
      start: tagStart,
      tagName,
    };
    const lowered = tagName.toLowerCase();
    cursor = RAW_TEXT_TAG_NAMES.has(lowered)
      ? findRawTextEnd(html, tagEnd + 1, lowered)
      : tagEnd + 1;
  }
}

/** ASCII case-insensitive prefix test, shared with the strict-CSP end-tag scan. */
export function htmlStartsWithAsciiCaseInsensitive(
  html: string,
  start: number,
  expected: string,
): boolean {
  if (start + expected.length > html.length) return false;

  for (let offset = 0; offset < expected.length; offset += 1) {
    const actualCode = html.charCodeAt(start + offset);
    const expectedCode = expected.charCodeAt(offset);
    const lowered = actualCode >= 65 && actualCode <= 90 ? actualCode + 32 : actualCode;
    if (lowered !== expectedCode) return false;
  }
  return true;
}

/**
 * Reports whether the character code that follows a tag name ends it. HTML
 * recognizes an end tag name when it is followed by whitespace, `/`, or `>`;
 * `=` and `-` stay part of the name, so `</scriptx>` and `</script-foo>` do not
 * close a script element.
 */
export function isHtmlEndTagBoundary(code: number): boolean {
  return code === 47 || code === 62 || isHtmlWhitespace(code);
}

export function hasHtmlAttribute(attrs: string, name: string): boolean {
  const expectedName = name.toLowerCase();
  for (const attributeName of scanHtmlAttributeNames(attrs)) {
    if (attributeName.toLowerCase() === expectedName) return true;
  }
  return false;
}

export function readHtmlAttributeValue(
  attrs: string,
  name: string,
): string | null {
  const expectedName = name.toLowerCase();
  for (const attribute of scanHtmlAttributes(attrs)) {
    if (attribute.name.toLowerCase() === expectedName) {
      return attribute.value ?? '';
    }
  }
  return null;
}

export function findInlineEventAttribute(attrs: string): string | null {
  for (const attributeName of scanHtmlAttributeNames(attrs)) {
    if (isInlineEventAttributeName(attributeName)) return attributeName;
  }
  return null;
}

/**
 * Reports whether an attribute name is an inline event handler (`onclick` and
 * friends). Attribute names are matched as browsers parse them: a character
 * reference in a name stays literal text, so `on&#99;lick` is not a handler.
 */
export function isInlineEventAttributeName(name: string): boolean {
  return /^on[a-z][\w:-]*$/i.test(name);
}

export function* scanHtmlAttributeNames(attrs: string): Generator<string> {
  for (const attribute of scanHtmlAttributes(attrs)) {
    yield attribute.name;
  }
}

export function* scanHtmlAttributes(attrs: string): Generator<HtmlAttribute> {
  let cursor = 0;
  while (cursor < attrs.length) {
    cursor = skipHtmlAttributeDelimiters(attrs, cursor);
    if (cursor >= attrs.length) return;

    const nameStart = cursor;
    while (
      cursor < attrs.length &&
      !isHtmlAttributeNameDelimiter(attrs.charCodeAt(cursor))
    ) {
      cursor += 1;
    }

    const attributeName = attrs.slice(nameStart, cursor);

    cursor = skipHtmlWhitespace(attrs, cursor);
    if (attrs[cursor] !== '=') {
      if (attributeName) yield { name: attributeName, value: null };
      continue;
    }

    cursor = skipHtmlWhitespace(attrs, cursor + 1);
    if (attrs[cursor] === '"' || attrs[cursor] === "'") {
      const quote = attrs[cursor] ?? '';
      cursor += 1;
      const valueStart = cursor;
      while (cursor < attrs.length && attrs[cursor] !== quote) cursor += 1;
      const value = attrs.slice(valueStart, cursor);
      if (cursor < attrs.length) cursor += 1;
      if (attributeName) yield { name: attributeName, value };
      continue;
    }

    const valueStart = cursor;
    while (
      cursor < attrs.length &&
      !isHtmlWhitespace(attrs.charCodeAt(cursor))
    ) {
      cursor += 1;
    }
    const value = attrs.slice(valueStart, cursor);
    if (attributeName) yield { name: attributeName, value };
  }
}

function skipHtmlAttributeDelimiters(value: string, start: number): number {
  let cursor = start;
  while (cursor < value.length) {
    const next = skipHtmlWhitespace(value, cursor);
    // Browser parsers treat an unexpected solidus before an attribute name as
    // a parse error, then continue in the before-attribute-name state. Mirror
    // that boundary so `<button/onclick=...>` is scanned as an onclick attr
    // without making `/` unsafe inside unquoted attribute values.
    if (value[next] !== '/') return next;
    cursor = next + 1;
  }
  return cursor;
}

function skipHtmlWhitespace(value: string, start: number): number {
  let cursor = start;
  while (cursor < value.length && isHtmlWhitespace(value.charCodeAt(cursor))) {
    cursor += 1;
  }
  return cursor;
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isHtmlTagNameChar(code: number): boolean {
  return (
    isAsciiAlpha(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 58
  );
}

function isHtmlAttributeNameDelimiter(code: number): boolean {
  return isHtmlWhitespace(code) || code === 47 || code === 61 || code === 62;
}

export function isHtmlWhitespace(code: number): boolean {
  return code === 9 || code === 10 || code === 12 || code === 13 || code === 32;
}
