/**
 * Browser-safe HTML start-tag and attribute scanning shared by server-side
 * strict-CSP validation and client-side SPA navigation. The scanners follow the
 * states a browser tokenizer reaches — attribute states, so a quoted `>` cannot
 * hide attributes that follow it, the markup regions that never become tags, so a
 * comment, a CDATA section, a bogus comment, or a raw-text element body cannot
 * hide a real start tag behind inert text or be reported as one, and the content
 * mode an open `svg` or `math` element puts the tokenizer in, so a body a browser
 * parses as markup is never skipped as text.
 */

export interface HtmlStartTag {
  attrs: string;
  end: number;
  start: number;
  tagName: string;
  /**
   * The namespace a browser inserts this tag's element in. An element is HTML
   * unless an open `svg` or `math` element puts the tokenizer in foreign content,
   * so a reader that has to know which element it is looking at — a `script` in
   * the SVG namespace is external through `href`, not `src` — reads this and not
   * the tag name alone.
   */
  namespace: HtmlNamespace;
  /**
   * Whether the start tag carried the self-closing flag: a solidus in the
   * before-attribute-name state immediately before the `>`. A browser honors the
   * flag only in foreign content, where it makes the element complete, so this is
   * the flag and not a statement that the element has no children.
   */
  selfClosing: boolean;
}

export interface HtmlAttribute {
  name: string;
  value: string | null;
}

/**
 * The `>` that ends a start tag, and whether the tag set the self-closing flag on
 * the way there.
 */
interface HtmlStartTagBoundary {
  end: number;
  selfClosing: boolean;
}

/**
 * Finds the `>` that ends a start tag by following the attribute states a
 * browser tokenizer reaches after the tag name. Quoted attribute values are
 * skipped as a unit, so a `>` inside `title="a > b"` cannot hide attributes
 * that follow it, while a quote inside an unquoted value stays value text.
 * An unterminated quoted value falls back to the first `>` boundary so a
 * malformed tag can never stop the scan before later tags.
 *
 * The self-closing flag is read from the state it is set in: a solidus in the
 * before-attribute-name state immediately before the `>`. A solidus anywhere else
 * — at the end of an unquoted value (`<g d=M0,0/>`) or followed by anything but
 * `>` — is not the flag, and treating it as one would report an element as
 * complete when a browser leaves it open.
 */
function readHtmlStartTagBoundary(
  html: string,
  from: number,
): HtmlStartTagBoundary | null {
  let cursor = from;
  while (cursor < html.length) {
    const code = html.charCodeAt(cursor);
    // Before an attribute name the tokenizer ignores whitespace.
    if (isHtmlWhitespace(code)) {
      cursor += 1;
      continue;
    }
    if (code === 47) {
      // A solidus here starts the self-closing state: a following `>` sets the
      // flag, and anything else is a parse error that resumes this state.
      if (html.charCodeAt(cursor + 1) === 62) {
        return { end: cursor + 1, selfClosing: true };
      }
      cursor += 1;
      continue;
    }
    if (code === 62) return { end: cursor, selfClosing: false };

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
      if (closingQuote === -1) {
        const fallback = html.indexOf('>', from);
        return fallback === -1 ? null : { end: fallback, selfClosing: false };
      }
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
  return null;
}

/**
 * Element names whose content a browser tokenizes as text rather than as markup:
 * the raw-text and RCDATA elements, the elements that take the generic raw-text
 * algorithm, and `plaintext`, whose content runs to the end of the document.
 *
 * The set is an *HTML content* rule. A browser enters those states only when the
 * tree builder inserts an element in the HTML namespace, so the same names carry
 * markup when they name an SVG or MathML element — `<svg><title>` is an SVG title
 * whose content is a sequence of tokens, not RCDATA.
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
 * The namespace a start tag's element is inserted in. Only these three are
 * reachable from an HTML document: `svg` and `math` switch the tokenizer into
 * foreign content, and every other tag is HTML unless it is inside one of them.
 */
export type HtmlNamespace = 'html' | 'mathml' | 'svg';

/**
 * How a browser treats an element's children. `html` and `mathml-text` are the
 * two integration points: both hand the children to the HTML rules, but only a
 * MathML text integration point has the `mglyph`/`malignmark` exception, so the
 * two cannot be collapsed into one boolean without giving those two element
 * names an HTML reading a browser never gives them.
 */
type ChildrenContentMode = 'foreign' | 'html' | 'mathml-text';

/**
 * One element the scan has entered, in the order a tree builder would open it.
 * `childrenContent` records whether the foreign element is an integration point
 * whose *children* a browser parses as HTML again, which is what decides whether
 * a nested `title`, `style`, or `script` takes a raw-text body or carries markup.
 */
interface OpenHtmlElement {
  childrenContent: ChildrenContentMode;
  name: string;
  namespace: HtmlNamespace;
}

/**
 * The elements a browser would have open at the scan position, with a count per
 * name so closing an element only walks the elements it actually closes.
 *
 * The stack holds nothing while no foreign element is open: an HTML document's
 * content mode is HTML whatever its nesting is, so an HTML element is only worth
 * remembering once foreign content has started. That keeps the scan's work
 * linear in the document for the ordinary case, and the per-name count keeps an
 * end tag with no open match from walking a deep stack.
 */
interface OpenHtmlElements {
  counts: Map<string, number>;
  elements: OpenHtmlElement[];
}

/**
 * SVG elements that are HTML integration points: a browser processes their
 * children as HTML content, so `<svg><title><a onclick="…">` creates an HTML
 * anchor whose handler is live even though the title is an SVG element.
 */
const SVG_HTML_INTEGRATION_POINT_TAG_NAMES = new Set([
  'desc',
  'foreignobject',
  'title',
]);

/** The one MathML element whose `svg` child the dispatcher hands to the HTML rules. */
const ANNOTATION_XML_ELEMENT_NAME = 'annotation-xml';

/**
 * MathML text integration points. A browser processes their children as HTML
 * content, with one exception: a `mglyph` or `malignmark` start tag is still a
 * MathML element, so `<math><mtext><mglyph>` inserts foreign content and a
 * `style` or `title` inside it keeps its foreign reading.
 */
const MATHML_TEXT_INTEGRATION_POINT_TAG_NAMES = new Set([
  'mi',
  'mn',
  'mo',
  'ms',
  'mtext',
]);

/**
 * The two MathML element names a text integration point does *not* hand to the
 * HTML rules. They stay in the MathML namespace, and the elements they contain
 * are foreign content again — so a `<style>` or `<title>` below one is a foreign
 * element whose body a browser tokenizes as markup, never as raw text.
 */
const MATHML_FOREIGN_CONTENT_CHILD_TAG_NAMES = new Set(['malignmark', 'mglyph']);

/**
 * HTML start tags that end foreign content. A browser pops the foreign elements
 * off the stack and reprocesses one of these in HTML content, so `<svg><g><div>`
 * is an HTML `div` with an HTML-namespace handler.
 */
const FOREIGN_CONTENT_BREAKOUT_TAG_NAMES = new Set([
  'b',
  'big',
  'blockquote',
  'body',
  'br',
  'center',
  'code',
  'dd',
  'div',
  'dl',
  'dt',
  'em',
  'embed',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'hr',
  'i',
  'img',
  'li',
  'listing',
  'menu',
  'meta',
  'nobr',
  'ol',
  'p',
  'pre',
  'ruby',
  's',
  'small',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'table',
  'tt',
  'u',
  'ul',
  'var',
]);

/** HTML elements that never have children, so they are never left open. */
const VOID_TAG_NAMES = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/**
 * Reports whether a browser parses the children of the innermost open element as
 * HTML content. Nothing open, an HTML element, and a foreign integration point
 * all mean HTML; any other foreign element means foreign content.
 */
function childrenAreHtmlContent(open: OpenHtmlElements): boolean {
  const innermost = open.elements[open.elements.length - 1];
  if (innermost === undefined) return true;
  return innermost.namespace === 'html' || innermost.childrenContent !== 'foreign';
}

/**
 * Reports whether a start tag is the one case a MathML text integration point
 * does not hand to the HTML rules. The element must be the text integration
 * point itself — an HTML descendant of it is an ordinary HTML context, where
 * `mglyph` is just an unknown HTML element — and an *HTML* integration point
 * (`annotation-xml` with an HTML encoding) has no such exception at all, so its
 * `mglyph` children are HTML content like every other start tag.
 */
function staysForeignContentInsideTextIntegrationPoint(
  innermost: OpenHtmlElement | undefined,
  tagName: string,
): boolean {
  return (
    innermost?.namespace === 'mathml' &&
    innermost.childrenContent === 'mathml-text' &&
    MATHML_FOREIGN_CONTENT_CHILD_TAG_NAMES.has(tagName)
  );
}

/**
 * Reports whether the innermost open element is outside the HTML namespace. This
 * is the condition the tokenizer uses for a `<![CDATA[` section, which is a real
 * CDATA section in foreign content and a bogus comment in HTML content.
 */
function inForeignNamespace(open: OpenHtmlElements): boolean {
  const innermost = open.elements[open.elements.length - 1];
  return innermost !== undefined && innermost.namespace !== 'html';
}

/**
 * Resolves the namespace a start tag's element is inserted in, popping the
 * elements a browser pops first. In HTML content, only `svg` and `math` enter
 * foreign content. In foreign content, a breakout tag leaves it.
 */
function readStartTagNamespace(
  tagName: string,
  attrs: string,
  open: OpenHtmlElements,
): HtmlNamespace {
  const innermost = open.elements[open.elements.length - 1];
  if (childrenAreHtmlContent(open)) {
    if (staysForeignContentInsideTextIntegrationPoint(innermost, tagName)) {
      return 'mathml';
    }
    if (tagName === 'svg') return 'svg';
    if (tagName === 'math') return 'mathml';
    return 'html';
  }

  // The tree-construction dispatcher hands a `svg` start tag to the HTML rules
  // whenever the adjusted current node is a MathML `annotation-xml` element,
  // whether or not that element is an HTML integration point. The element is
  // therefore an SVG element even under a foreign encoding, and SVG's content
  // model applies: an SVG `title`, `desc`, or `foreignObject` below it is an HTML
  // integration point again. Reading it as MathML kept the title foreign, so an
  // inert raw-text body under it was scanned as markup and refused.

  // The tree-construction dispatcher hands a `svg` start tag to the HTML rules
  // whenever the adjusted current node is a MathML `annotation-xml` element,
  // whether or not that element is an HTML integration point. The element is
  // therefore an SVG element even under a foreign encoding, and SVG's content
  // model applies: an SVG `title`, `desc`, or `foreignObject` below it is an HTML
  // integration point again. Reading it as MathML kept the title foreign, so an
  // inert raw-text body under it was scanned as markup and refused.
  if (
    innermost?.namespace === 'mathml' &&
    innermost.name === ANNOTATION_XML_ELEMENT_NAME &&
    tagName === 'svg'
  ) {
    return 'svg';
  }

  if (breaksOutOfForeignContent(tagName, attrs)) {
    // A browser pops foreign elements until the current node is an HTML
    // element, an HTML integration point, or a MathML text integration point,
    // then reprocesses the tag in HTML content.
    while (open.elements.length > 0) {
      const popped = open.elements[open.elements.length - 1];
      if (popped === undefined) break;
      if (popped.namespace === 'html' || popped.childrenContent !== 'foreign') break;
      popHtmlElement(open);
    }
    return 'html';
  }

  return innermost?.namespace === 'mathml' ? 'mathml' : 'svg';
}

/**
 * Reports whether a start tag breaks out of foreign content: the HTML elements a
 * browser reprocesses in HTML content, plus `font`, which breaks out only when it
 * carries one of its legacy presentation attributes.
 */
function breaksOutOfForeignContent(tagName: string, attrs: string): boolean {
  if (FOREIGN_CONTENT_BREAKOUT_TAG_NAMES.has(tagName)) return true;
  if (tagName !== 'font') return false;
  return (
    hasHtmlAttribute(attrs, 'color') ||
    hasHtmlAttribute(attrs, 'face') ||
    hasHtmlAttribute(attrs, 'size')
  );
}

/**
 * Reports how a browser treats a foreign element's children: as HTML content
 * (an HTML integration point), as HTML content with the `mglyph`/`malignmark`
 * exception (a MathML text integration point), or as foreign content.
 */
function readChildrenContentMode(
  tagName: string,
  namespace: HtmlNamespace,
  attrs: string,
): ChildrenContentMode {
  if (namespace === 'svg') {
    return SVG_HTML_INTEGRATION_POINT_TAG_NAMES.has(tagName) ? 'html' : 'foreign';
  }
  if (namespace !== 'mathml') return 'foreign';
  if (MATHML_TEXT_INTEGRATION_POINT_TAG_NAMES.has(tagName)) return 'mathml-text';
  if (tagName !== 'annotation-xml') return 'foreign';

  // `annotation-xml` is an HTML integration point only for an HTML encoding, and
  // a browser compares the attribute value with an ASCII case-insensitive *exact*
  // match. Surrounding whitespace is part of the value, so `encoding=" text/html "`
  // is not an HTML encoding and the element's children stay foreign content — a
  // `<style>` or `<title>` below it is a foreign element whose body a browser
  // tokenizes as markup. Trimming the value here would hide that markup.
  //
  // The value a browser compares is the *parsed* attribute value, so a character
  // reference is resolved first: `encoding="text&#47;html"` is read as
  // `text/html` by every user agent and is an HTML encoding, and comparing the raw
  // markup kept the element foreign and refused an inert document. Decoding does
  // not loosen the match — the decoded value is still compared untrimmed and for
  // equality, so padding written as `&#32;` and a charset suffix stay foreign.
  const encoding = readHtmlAttributeValue(attrs, 'encoding');
  if (encoding === null) return 'foreign';
  const decodedEncoding = decodeHtmlAttributeValue(encoding);
  return equalsAsciiCaseInsensitive(decodedEncoding, 'text/html') ||
    equalsAsciiCaseInsensitive(decodedEncoding, 'application/xhtml+xml')
    ? 'html'
    : 'foreign';
}

/**
 * Exact ASCII case-insensitive comparison, as the HTML parsing rules compare
 * attribute values against fixed keywords. It is equality, not a prefix match and
 * not a trim, on the value the caller already resolved.
 */
export function equalsAsciiCaseInsensitive(value: string, expected: string): boolean {
  if (value.length !== expected.length) return false;
  for (let offset = 0; offset < expected.length; offset += 1) {
    const actualCode = value.charCodeAt(offset);
    const lowered = actualCode >= 65 && actualCode <= 90 ? actualCode + 32 : actualCode;
    if (lowered !== expected.charCodeAt(offset)) return false;
  }
  return true;
}

/**
 * The named character references that can contribute a character of a compared
 * attribute value.
 *
 * Every attribute value this module's decoder is used for is compared against a
 * fixed vocabulary — an `annotation-xml` encoding name, a base64 CSP nonce value,
 * or a script media type — and those vocabularies are built from ASCII letters
 * and digits plus `/`, `+`, `-`, `_`, `=`, `;`, and ASCII whitespace. Of the 2125
 * semicolon-terminated named references in the WHATWG table, exactly the entries
 * below produce a character in that set; every other reference decodes to a
 * character outside every compared vocabulary, so decoding it or leaving it
 * literal cannot change any comparison's answer. That keeps a 2200-entry table
 * out of a module that ships to the browser.
 *
 * The set is the union over those comparisons, not one of their minimums:
 * `&sol;` and `&plus;` matter to an encoding name, `&equals;`, `&lowbar;`, and
 * `&UnderBar;` to a base64 nonce value, and `&semi;`, `&Tab;`, and `&NewLine;` to
 * a media type — its parameter separator, and the whitespace a MIME type's
 * essence ignores. `&period;` is deliberately absent because no compared value
 * contains `.`.
 */
const DECODABLE_NAMED_CHARACTER_REFERENCES = new Map<string, string>([
  ['NewLine', '\n'],
  ['Tab', '\t'],
  ['UnderBar', '_'],
  ['equals', '='],
  ['lowbar', '_'],
  ['plus', '+'],
  ['semi', ';'],
  ['sol', '/'],
]);

/**
 * Resolves the character references in an attribute value, for a comparison that
 * has to match the value a browser parses.
 *
 * A browser decodes character references in an attribute value before anything
 * reads it, so a comparison against raw markup answers a question no user agent
 * asks: `encoding="text&#47;html"` is `text/html` to every one of them, and
 * `nonce="a&#47;b"` is the nonce `a/b` the policy grants.
 *
 * The decoder is bounded by the comparisons it serves, and the bound is argued
 * from characters rather than from samples. Numeric references can produce any
 * character and all of them are decoded, in the forms an attribute value accepts
 * (`&#47;`, `&#047;`, `&#x2F;`, with or without the trailing semicolon, and with
 * the replacement character for a value an attribute cannot carry). Named
 * references are decoded from the set above, which is every entry of the WHATWG
 * table that can produce a character any compared value is built from. A named
 * reference without its semicolon is never decoded, because none of them is one
 * of the legacy no-semicolon forms.
 *
 * One caller compares the decoded value for *equality* against a single expected
 * spelling (`encoding`), and one compares a decoded nonce for equality against a
 * policy value, so decoding never widens a comparison on its own: it only lets a
 * comparison see the value a browser sees.
 */
export function decodeHtmlAttributeValue(value: string): string {
  if (!value.includes('&')) return value;

  let out = '';
  let cursor = 0;
  while (cursor < value.length) {
    const ampersand = value.indexOf('&', cursor);
    if (ampersand === -1) {
      out += value.slice(cursor);
      break;
    }
    out += value.slice(cursor, ampersand);
    const reference = readHtmlCharacterReferenceAt(value, ampersand);
    if (reference === null) {
      out += '&';
      cursor = ampersand + 1;
      continue;
    }
    out += reference.text;
    cursor = reference.end;
  }
  return out;
}

/** Reads one character reference at `ampersand`, or `null` when it is literal text. */
function readHtmlCharacterReferenceAt(
  value: string,
  ampersand: number,
): { end: number; text: string } | null {
  if (value[ampersand + 1] === '#') {
    return readNumericCharacterReferenceAt(value, ampersand);
  }

  for (const [name, text] of DECODABLE_NAMED_CHARACTER_REFERENCES) {
    const nameEnd = ampersand + 1 + name.length;
    // A named reference is case-sensitive, and both references decoded here are
    // semicolon-terminated forms with no legacy no-semicolon spelling.
    if (value.slice(ampersand + 1, nameEnd) !== name) continue;
    if (value[nameEnd] !== ';') continue;
    return { end: nameEnd + 1, text };
  }
  return null;
}

/** Reads a numeric character reference, which an attribute value always decodes. */
function readNumericCharacterReferenceAt(
  value: string,
  ampersand: number,
): { end: number; text: string } | null {
  let cursor = ampersand + 2;
  const hexadecimal = value[cursor] === 'x' || value[cursor] === 'X';
  if (hexadecimal) cursor += 1;

  const digitsStart = cursor;
  while (
    cursor < value.length &&
    isCharacterReferenceDigit(value.charCodeAt(cursor), hexadecimal)
  ) {
    cursor += 1;
  }
  if (cursor === digitsStart) return null;

  const codePoint = Number.parseInt(
    value.slice(digitsStart, cursor),
    hexadecimal ? 16 : 10,
  );
  if (value[cursor] === ';') cursor += 1;
  return { end: cursor, text: characterReferenceText(codePoint) };
}

/**
 * The text a numeric reference produces, for the comparison this decoder serves.
 * The C1 range is not remapped to Windows-1252 and the null and surrogate values
 * become the replacement character, exactly as a browser reads them; no remapped
 * value is a character of a compared encoding name, so the difference cannot
 * change a comparison's answer.
 */
function characterReferenceText(codePoint: number): string {
  if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
    return '\uFFFD';
  }
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return '\uFFFD';
  return String.fromCodePoint(codePoint);
}

/** A decimal or hexadecimal digit, as a numeric character reference reads it. */
function isCharacterReferenceDigit(code: number, hexadecimal: boolean): boolean {
  if (code >= 48 && code <= 57) return true;
  if (!hexadecimal) return false;
  const lowered = code >= 65 && code <= 90 ? code + 32 : code;
  return lowered >= 97 && lowered <= 102;
}

/** Records an element as open, counting it by name. */
function pushHtmlElement(open: OpenHtmlElements, element: OpenHtmlElement): void {
  open.elements.push(element);
  open.counts.set(element.name, (open.counts.get(element.name) ?? 0) + 1);
}

/** Closes the innermost open element. */
function popHtmlElement(open: OpenHtmlElements): void {
  const closed = open.elements.pop();
  if (closed === undefined) return;
  const remaining = (open.counts.get(closed.name) ?? 1) - 1;
  if (remaining > 0) open.counts.set(closed.name, remaining);
  else open.counts.delete(closed.name);
}

/**
 * Closes the innermost open element named by an end tag, exactly as a browser's
 * "any other end tag" steps do: the matching element and everything opened after
 * it are closed, and an end tag with no matching open element closes nothing.
 */
function closeHtmlElement(open: OpenHtmlElements, tagName: string): void {
  if (!open.counts.has(tagName)) return;
  while (open.elements.length > 0) {
    const closed = open.elements[open.elements.length - 1];
    popHtmlElement(open);
    if (closed?.name === tagName) return;
  }
}

/**
 * Returns the index just past an inert markup region that begins at `index`, or
 * `null` when this `<` does not begin one. The regions follow the tokenizer
 * states a browser reaches: `<!--` starts a comment that ends at `-->`, at
 * `--!>`, or — for the two abrupt-closing forms `<!-->` and `<!--->` — at once;
 * any other `<!` is a bogus comment that ends at the first `>`; and a `<?` is a
 * bogus comment too.
 * None of them produces an element, so nothing inside them is scanned as one.
 *
 * `<![CDATA[` is where the two content modes part. In HTML content a browser
 * reads it as a bogus comment that ends at the first `>`. In foreign content it
 * is a real CDATA section that ends at `]]>`, and everything before that
 * terminator is text no element is created from — so reading it as a
 * `>`-terminated bogus comment there would report markup a browser never
 * creates, which is over-rejection in the opposite direction.
 *
 * The abrupt-closing forms are load-bearing: a scanner that waited for a later
 * `-->` would treat real markup after `<!-->` as comment text and miss an active
 * attribute there.
 */
function findInertMarkupEnd(
  html: string,
  index: number,
  foreignContent: boolean,
): number | null {
  if (html.startsWith('<!--', index)) {
    const abruptEnd = index + 4;
    if (html[abruptEnd] === '>') return abruptEnd + 1;
    if (html[abruptEnd] === '-' && html[abruptEnd + 1] === '>') return abruptEnd + 2;
    const close = findFirstOf(html, ['-->', '--!>'], abruptEnd);
    return close === -1 ? html.length : close.index + close.length;
  }
  const next = html[index + 1];
  // In HTML content a `<![CDATA[` section is a bogus comment too, and it ends at
  // the first `>`: treating it as a `]]>`-terminated region there would swallow
  // real markup that a browser creates after that `>`. The earlier terminator is
  // the safe one in HTML content, and the only correct one in foreign content is
  // its real `]]>` terminator.
  if (next === '!') {
    if (foreignContent && html.startsWith('<![CDATA[', index)) {
      const cdataClose = html.indexOf(']]>', index + 9);
      return cdataClose === -1 ? html.length : cdataClose + 3;
    }
    const close = html.indexOf('>', index + 2);
    return close === -1 ? html.length : close + 1;
  }
  if (next === '?') {
    const close = html.indexOf('>', index + 2);
    return close === -1 ? html.length : close + 1;
  }
  if (next === '/') {
    const nameChar = html.charCodeAt(index + 2);
    if (isAsciiAlpha(nameChar)) {
      // A well-formed end tag: the scan consumes it itself, because it closes the
      // element the content-mode state is tracking.
      return null;
    }
    // `</>` is a bogus comment that ends at the first `>`.
    const close = html.indexOf('>', index + 2);
    return close === -1 ? html.length : close + 1;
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
  // The elements a browser would have open at the scan position. Only the ones
  // that decide a content mode are tracked, which is enough to know whether a
  // `title`, `style`, `script`, or `<![CDATA[` carries markup or text — and it is
  // this state that keeps an SVG/MathML body from being skipped as inert text.
  //
  // `template` is the one element whose content this scan reads as markup that a
  // browser does not connect: the tree builder parses a `template` body into a
  // detached `DocumentFragment`, so a handler attribute, a `script`, or a `style`
  // inside one runs nowhere in the served document. The scan still reports those
  // tags, and both consumers still refuse them, because the body exists to be
  // cloned and a clone is connected: the same handler and the same script run as
  // soon as a consumer appends a clone of `template.content` to the document
  // (Chrome 156 and jsdom agree, and `repro_FT-R4-03` pins both readings). A scan
  // that answered "inert" would be answering about the initial document while
  // saying nothing about the clone it cannot see, so it takes the reading in which
  // the body can become active. The bound is that only active markup inside a
  // template is refused — ordinary template content is accepted.
  const open: OpenHtmlElements = { counts: new Map(), elements: [] };
  let cursor = 0;
  while (cursor < html.length) {
    const tagStart = html.indexOf('<', cursor);
    if (tagStart === -1) return;

    const inertEnd = findInertMarkupEnd(html, tagStart, inForeignNamespace(open));
    if (inertEnd !== null) {
      cursor = inertEnd;
      continue;
    }

    const nameStart = tagStart + 1;
    const firstNameChar = html.charCodeAt(nameStart);
    if (firstNameChar === 47 && isAsciiAlpha(html.charCodeAt(nameStart + 1))) {
      let nameEnd = nameStart + 2;
      while (
        nameEnd < html.length &&
        isHtmlTagNameChar(html.charCodeAt(nameEnd))
      ) {
        nameEnd += 1;
      }
      const endTag = readHtmlStartTagBoundary(html, nameEnd);
      if (endTag === null) return;
      closeHtmlElement(open, html.slice(nameStart + 1, nameEnd).toLowerCase());
      cursor = endTag.end + 1;
      continue;
    }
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

    const tag = readHtmlStartTagBoundary(html, nameEnd);
    if (tag === null) return;

    const tagName = html.slice(nameStart, nameEnd);
    const attrs = html.slice(nameEnd, tag.end);
    const lowered = tagName.toLowerCase();
    // The namespace is resolved before the tag is reported, because it is part of
    // what a reader has to know: an `script` element is external through a
    // different attribute in each namespace, and a foreign element's content is
    // markup rather than raw text.
    const namespace = readStartTagNamespace(lowered, attrs, open);
    yield {
      attrs,
      end: tag.end + 1,
      namespace,
      selfClosing: tag.selfClosing,
      start: tagStart,
      tagName,
    };

    if (namespace === 'html') {
      // The self-closing flag is ignored on an HTML element, so only a void
      // element is left out of the open stack. An HTML element is remembered only
      // while foreign content is open above it: outside that, every child is HTML
      // content whatever the nesting is.
      if (!VOID_TAG_NAMES.has(lowered) && open.elements.length > 0) {
        pushHtmlElement(open, {
          childrenContent: 'foreign',
          name: lowered,
          namespace,
        });
      }
    } else if (!tag.selfClosing) {
      // In foreign content the self-closing flag is honored, so `<path/>` is
      // complete and `<g>` stays open.
      pushHtmlElement(open, {
        childrenContent: readChildrenContentMode(lowered, namespace, attrs),
        name: lowered,
        namespace,
      });
    }

    cursor =
      namespace === 'html' && RAW_TEXT_TAG_NAMES.has(lowered)
        ? findRawTextEnd(html, tag.end + 1, lowered)
        : tag.end + 1;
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

/**
 * Reports whether a `script` start tag's own content is the script — whether the
 * element has an inline body that no external resource supersedes.
 *
 * The answer depends on the namespace the element is inserted in, because the
 * attribute that makes a script external is namespace-specific:
 *
 * - An HTML `script` is external through `src`, and a browser never runs the body
 *   of an element that has it: `<script src="…">fallback</script>` is a fallback
 *   for an asset that never loads, not inline code.
 * - An SVG `script` is external through `href`/`xlink:href` and ignores `src`,
 *   which is not an SVG script attribute. `<svg><script src="…">code</script>`
 *   therefore runs `code`, and only the `href` forms leave the body unrun. A
 *   self-closed foreign element is complete at its `>`, so it has no body at all.
 * - A MathML `script` runs in no engine — MathML Core defines no `script`
 *   element — but its content is what would run if one did, so it counts as an
 *   inline body here and each consumer decides what to do with that.
 */
export function hasInlineScriptBody(tag: HtmlStartTag): boolean {
  if (tag.namespace === 'svg') {
    if (hasHtmlAttribute(tag.attrs, 'href') || hasHtmlAttribute(tag.attrs, 'xlink:href')) {
      return false;
    }
    return !tag.selfClosing;
  }
  return !hasHtmlAttribute(tag.attrs, 'src');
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
