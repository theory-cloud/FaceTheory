import {
  decodeHtmlAttributeValue,
  hasInlineScriptBody,
  isInlineEventAttributeName,
  scanHtmlAttributes,
  scanHtmlStartTags,
  type HtmlAttribute,
  type HtmlStartTag,
} from './html-tokenizer.js';
import type { FaceAttributes } from './types.js';

/**
 * Inline capability summary for a destination `Content-Security-Policy` response
 * header: whether the policy permits inline script elements and executable
 * `javascript:`/`data:` URLs, inline event handler attributes, and inline
 * styles.
 */
export interface FaceCspInlinePolicy {
  inlineScriptsAllowed: boolean;
  inlineEventHandlersAllowed: boolean;
  inlineStylesAllowed: boolean;
  /**
   * The `nonce-…` values on the directive that decides inline scripts
   * (`script-src`, else `default-src`), intersected across every policy in the
   * header that restricts inline scripts. A destination that permits inline
   * scripts by nonce is not refusing the pages it serves, so an inline script
   * element carrying one of these nonces is not a policy violation this screen
   * can attribute to the destination. Empty when no restricting policy names a
   * nonce.
   *
   * The values are base64 strings, and a nonce is matched case-sensitively, so
   * each entry is the value exactly as the policy spells it — not a folded copy.
   */
  scriptNonceSources?: readonly string[];
}

const EXECUTABLE_URL_ATTRIBUTES = new Set([
  'action',
  'background',
  'data',
  'formaction',
  'href',
  'poster',
  'src',
  'xlink:href',
]);

/**
 * Derives the inline capability summary from a `Content-Security-Policy` header
 * value. Multiple comma-separated policies combine restrictively. Returns `null`
 * when no header is present, because an absent policy restricts nothing.
 */
export function cspInlinePolicyFromHeader(
  value: string | null | undefined,
): FaceCspInlinePolicy | null {
  const header = String(value ?? '').trim();
  if (!header) return null;

  let inlineScriptsAllowed = true;
  let inlineEventHandlersAllowed = true;
  let inlineStylesAllowed = true;
  // Intersection of the nonce sources named by the policies that restrict inline
  // scripts: a nonce only satisfies the screen when every such policy names it.
  let scriptNonceSources: string[] | null = null;

  for (const rawPolicy of header.split(',')) {
    const directives = parseNavigationCspDirectives(rawPolicy);
    const scriptSources = directiveChainSources(directives, [
      'script-src',
      'default-src',
    ]);
    if (!sourceListAllowsInline(scriptSources)) {
      inlineScriptsAllowed = false;
      const nonces = scriptSources
        .map(readCspNonceSource)
        .filter((nonce): nonce is string => nonce !== null);
      scriptNonceSources =
        scriptNonceSources === null
          ? nonces
          : scriptNonceSources.filter((nonce) => nonces.includes(nonce));
    }
    if (
      !directiveChainAllowsInline(directives, [
        'script-src-attr',
        'script-src',
        'default-src',
      ])
    ) {
      inlineEventHandlersAllowed = false;
    }
    if (
      !directiveChainAllowsInline(directives, [
        'style-src-attr',
        'style-src',
        'default-src',
      ])
    ) {
      inlineStylesAllowed = false;
    }
  }

  return {
    inlineScriptsAllowed,
    inlineEventHandlersAllowed,
    inlineStylesAllowed,
    scriptNonceSources: scriptNonceSources ?? [],
  };
}

/**
 * The slice of a navigation snapshot that is injected into the active document.
 * `applyFaceNavigationSnapshot` assigns `viewHtml` (or `bodyHtml` when the shell
 * has no view) through `innerHTML`, copies `headHtml` into `<head>`, and sets the
 * document/body attributes directly, so these are the strings and attributes a
 * destination policy has to clear.
 */
export interface FaceCspSnapshotContent {
  htmlAttrs: FaceAttributes;
  bodyAttrs: FaceAttributes;
  headHtml: string;
  bodyHtml: string;
  viewHtml: string | null;
}

/**
 * Refuses fetched same-origin HTML that carries active content the destination
 * CSP would have blocked. SPA navigation injects a snapshot into the active
 * document, and fetch cannot install the destination response's CSP headers, so
 * inline event handlers, executable URLs, `iframe srcdoc` documents, and
 * destination-disallowed inline styles would run under the shell's weaker policy.
 * A destination that complies with its own policy passes unchanged.
 *
 * The scan runs on markup that a document parser has already serialized. Fetched
 * bytes are not safe input here: attribute values keep their character
 * references until parsing, so `href="javascript&#58;..."` would pass a raw
 * scan and still become an executable URL once the parsed value is injected.
 * Callers that screen fetched bytes must parse them first and use
 * `validateFaceNavigationCspSnapshot` instead.
 */
export function validateFaceNavigationCspDocument(
  html: string,
  policy: FaceCspInlinePolicy,
): void {
  if (
    policy.inlineScriptsAllowed &&
    policy.inlineEventHandlersAllowed &&
    policy.inlineStylesAllowed
  ) {
    return;
  }

  for (const startTag of scanHtmlStartTags(String(html ?? ''))) {
    validateFaceNavigationCspStartTag(
      startTag.tagName.toLowerCase(),
      Array.from(scanHtmlAttributes(startTag.attrs)),
      policy,
      scriptShapeOf(startTag),
    );
  }
}

/**
 * Screens the parsed snapshot content that `applyFaceNavigationSnapshot` will
 * inject. Attribute values have already been decoded by the destination parse, so
 * character-reference encodings of `javascript:`/`data:` URLs cannot survive this
 * screen, and the document/body attributes that are applied with `setAttribute`
 * are screened alongside the serialized markup.
 */
export function validateFaceNavigationCspSnapshot(
  content: FaceCspSnapshotContent,
  policy: FaceCspInlinePolicy,
): void {
  if (
    policy.inlineScriptsAllowed &&
    policy.inlineEventHandlersAllowed &&
    policy.inlineStylesAllowed
  ) {
    return;
  }

  validateFaceNavigationCspStartTag(
    'html',
    readSnapshotAttributes(content.htmlAttrs),
    policy,
  );
  validateFaceNavigationCspStartTag(
    'body',
    readSnapshotAttributes(content.bodyAttrs),
    policy,
  );
  validateFaceNavigationCspDocument(content.headHtml, policy);
  validateFaceNavigationCspDocument(content.bodyHtml, policy);
  if (content.viewHtml !== null) {
    validateFaceNavigationCspDocument(content.viewHtml, policy);
  }
}

/**
 * The script-element reading a start tag carries into the screen: whether the
 * element's own content is the script. Synthesized document/body markers are not
 * script elements, so the default — an external-less script — is never read for
 * them.
 */
interface FaceNavigationScriptShape {
  inlineBody: boolean;
}

const NO_INLINE_SCRIPT_BODY: FaceNavigationScriptShape = { inlineBody: false };

function scriptShapeOf(startTag: HtmlStartTag): FaceNavigationScriptShape {
  return { inlineBody: hasInlineScriptBody(startTag) };
}

function validateFaceNavigationCspStartTag(
  tagName: string,
  attributes: readonly HtmlAttribute[],
  policy: FaceCspInlinePolicy,
  script: FaceNavigationScriptShape = NO_INLINE_SCRIPT_BODY,
): void {
  if (!policy.inlineStylesAllowed) {
    if (tagName === 'style') {
      throw new Error(
        'FaceTheory SPA navigation refused to inject an inline style element that the destination Content-Security-Policy blocks',
      );
    }
    if (hasInlineStyleAttribute(attributes)) {
      throw new Error(
        'FaceTheory SPA navigation refused to inject an inline style attribute that the destination Content-Security-Policy blocks',
      );
    }
  }

  if (!policy.inlineEventHandlersAllowed) {
    const eventName = findInlineEventHandlerAttribute(attributes);
    if (eventName) {
      throw new Error(
        `FaceTheory SPA navigation refused to inject inline event handler attribute "${eventName}" that the destination Content-Security-Policy blocks`,
      );
    }
  }

  if (!policy.inlineScriptsAllowed) {
    if (tagName === 'script' && isInlineExecutableScript(attributes, policy, script)) {
      throw new Error(
        'FaceTheory SPA navigation refused to inject an inline script element that the destination Content-Security-Policy blocks',
      );
    }
    if (tagName === 'iframe' && hasHtmlAttributeName(attributes, 'srcdoc')) {
      throw new Error(
        'FaceTheory SPA navigation refused to inject an iframe srcdoc document that the destination Content-Security-Policy would isolate',
      );
    }
    for (const attribute of attributes) {
      if (!EXECUTABLE_URL_ATTRIBUTES.has(attribute.name.toLowerCase())) {
        continue;
      }
      if (
        isExecutableUrlAttributeValue(
          tagName,
          attribute.name.toLowerCase(),
          attribute.value,
        )
      ) {
        throw new Error(
          `FaceTheory SPA navigation refused to inject executable URL attribute "${attribute.name}" that the destination Content-Security-Policy blocks`,
        );
      }
    }
  }
}

/**
 * Types a `script` element executes with. A script element whose `type` is
 * anything else is a data block — `application/ld+json`, `application/json`,
 * `importmap`, a `text/template`, or any vendor type — and a data block never
 * executes, so it is not active content the policy has to clear.
 */
const EXECUTABLE_SCRIPT_TYPES = new Set([
  '',
  'module',
  'application/ecmascript',
  'application/javascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/javascript',
  'text/jscript',
  'text/livescript',
]);

/**
 * Reports whether a `script` start tag is inline active content the destination
 * policy would have blocked.
 *
 * An external script (`src`) is not inline, and a data block is not executable,
 * so neither is refused. An inline script is refused unless the destination
 * permits inline scripts by nonce and the element carries *that* nonce: a
 * destination that served the page either ran the script under its own nonce
 * policy or blocked it there, so the screen cannot attribute a violation to the
 * page it served, and refusing the navigation would break a legitimate
 * nonce-based application. The comparison is the nonce value the policy names, not
 * the presence of a `nonce` attribute: a policy naming a nonce grants exactly that
 * value, and an element carrying any other value is inline script the destination
 * would have blocked.
 *
 * The managed sink is what makes the refusal defence in depth rather than the only
 * barrier: `applyFaceNavigationSnapshot` assigns `innerHTML`, which never
 * executes a `script` element, and head synchronization drops every non-JSON head
 * script. The screen enforces the destination policy on content that is inert at
 * that sink so a caller that reuses the snapshot's HTML elsewhere is not handed
 * active content the destination forbade.
 */
function isInlineExecutableScript(
  attributes: readonly HtmlAttribute[],
  policy: FaceCspInlinePolicy,
  script: FaceNavigationScriptShape,
): boolean {
  // The element's content is the script only when nothing supersedes it. An HTML
  // script with `src` and an SVG script with `href`/`xlink:href` are external, and
  // a self-closed foreign element has no body — see `hasInlineScriptBody`, which
  // reads the namespace `src` and `href` mean in.
  if (!script.inlineBody) return false;

  const type = findHtmlAttributeValue(attributes, 'type');
  if (!EXECUTABLE_SCRIPT_TYPES.has(readScriptMediaType(type))) return false;

  const nonce = findHtmlAttributeValue(attributes, 'nonce');
  if (nonce === null) return true;

  // The nonce a browser matches against the policy is the *parsed* attribute
  // value, so a character reference is resolved before the comparison:
  // `nonce="a&#47;b"` is the nonce `a/b`, and a policy granting `a/b` ran that
  // script at the destination. Reading raw markup refused a page the destination
  // served under its own policy. Decoding does not widen the grant — the decoded
  // value is still matched for exact equality and case-sensitively against the
  // values the deciding directive names, so any other value is still refused.
  const decodedNonce = decodeHtmlAttributeValue(nonce);
  // An empty attribute grants nothing, and nonce matching is case-sensitive.
  if (decodedNonce.length === 0) return true;
  return !(policy.scriptNonceSources ?? []).includes(decodedNonce);
}

function findHtmlAttributeValue(
  attributes: readonly HtmlAttribute[],
  name: string,
): string | null {
  for (const attribute of attributes) {
    if (attribute.name.toLowerCase() === name) return attribute.value ?? '';
  }
  return null;
}

/**
 * The MIME type essence of a `script` element's `type`, as a browser reads it
 * when it decides whether the element is a classic script or an inert data block.
 *
 * Two steps, in this order, because that is the order a browser applies them:
 *
 * - The attribute value is *parsed* before anything tests it, so character
 *   references are resolved first. `type="text&#47;javascript"` is
 *   `text/javascript`, which a browser executes; reading the raw markup answered
 *   "not an executable type" and admitted inline script the destination's own
 *   policy blocked.
 * - A MIME type is compared by its essence: parameters start at the first `;` and
 *   surrounding whitespace is not part of it, so `text/javascript;charset=utf-8`
 *   is still `text/javascript`. The raw comparison had the same gap in the other
 *   direction: an encoded `&#59;` hid the parameter and the type read as a data
 *   block.
 *
 * A `type` that is absent or empty names the classic script and stays executable,
 * exactly as it was before: that is the element shape the screen refuses most
 * of all.
 */
function readScriptMediaType(type: string | null): string {
  if (type === null) return '';
  const essence = decodeHtmlAttributeValue(type).split(';', 1)[0] ?? '';
  return essence.trim().toLowerCase();
}

function readSnapshotAttributes(attrs: FaceAttributes): HtmlAttribute[] {
  const out: HtmlAttribute[] = [];
  for (const [name, value] of Object.entries(attrs)) {
    // `syncAttributes` drops these, so they are never injected.
    if (value === undefined || value === null || value === false) continue;
    out.push({ name, value: value === true ? '' : String(value) });
  }
  return out;
}

function hasInlineStyleAttribute(attributes: readonly HtmlAttribute[]): boolean {
  return hasHtmlAttributeName(attributes, 'style');
}

function hasHtmlAttributeName(
  attributes: readonly HtmlAttribute[],
  name: string,
): boolean {
  return attributes.some((attribute) => attribute.name.toLowerCase() === name);
}

function findInlineEventHandlerAttribute(
  attributes: readonly HtmlAttribute[],
): string | null {
  for (const attribute of attributes) {
    if (isInlineEventAttributeName(attribute.name)) return attribute.name;
  }
  return null;
}

function parseNavigationCspDirectives(policy: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const rawDirective of policy.split(';')) {
    const tokens = rawDirective.trim().split(/\s+/).filter(Boolean);
    const name = tokens.shift()?.toLowerCase();
    if (!name || directives.has(name)) continue;
    // Directive names are case-insensitive; the source expressions keep their
    // case because a `nonce-…` value is compared against an element's `nonce`
    // attribute value, and that comparison is case-sensitive.
    directives.set(name, tokens);
  }
  return directives;
}

/**
 * The source list of the first directive present in the chain, or an empty list
 * when the chain names no directive (an absent directive restricts nothing).
 */
function directiveChainSources(
  directives: Map<string, string[]>,
  names: readonly string[],
): readonly string[] {
  for (const name of names) {
    const sources = directives.get(name);
    if (sources !== undefined) return sources;
  }
  return [];
}

function directiveChainAllowsInline(
  directives: Map<string, string[]>,
  names: readonly string[],
): boolean {
  return sourceListAllowsInline(directiveChainSources(directives, names));
}

function sourceListAllowsInline(sources: readonly string[]): boolean {
  let allowsUnsafeInline = false;
  let restrictsInline = false;

  for (const source of sources) {
    const keyword = readCspKeyword(source);
    if (keyword === null) continue;
    if (keyword === 'unsafe-inline') {
      allowsUnsafeInline = true;
      continue;
    }
    // CSP3 ignores 'unsafe-inline' when the directive also carries a nonce, a
    // hash, or 'strict-dynamic'.
    if (
      keyword === 'strict-dynamic' ||
      keyword.startsWith('nonce-') ||
      /^sha(256|384|512)-/.test(keyword)
    ) {
      restrictsInline = true;
    }
  }

  // A present directive with no matching source blocks inline content.
  return allowsUnsafeInline && !restrictsInline;
}

/**
 * Reads a single-quoted CSP keyword-source. Bare tokens are never keywords:
 * `unsafe-inline` without quotes, a double-quoted `"unsafe-inline"`, and host
 * sources such as `unsafe-inline.example.com` all stay non-matching, exactly as
 * a browser parses them.
 */
function readCspKeyword(source: string): string | null {
  if (source.length < 3) return null;
  if (!source.startsWith("'") || !source.endsWith("'")) return null;
  const keyword = source.slice(1, -1);
  if (keyword.length === 0 || keyword.includes("'")) return null;
  return keyword.toLowerCase();
}

/**
 * Reads a single-quoted `'nonce-…'` source expression and returns its value with
 * the case the policy spells it in.
 *
 * The `nonce-` prefix is matched case-insensitively, the way a browser matches a
 * keyword, but the value it names is base64 and a browser compares it against the
 * element's `nonce` attribute value case-sensitively. Returning the folded form
 * would make the screen admit a nonce the policy never named and refuse one it
 * did. A bare `nonce-…` token is a host source to a browser, not a nonce, and an
 * empty value names nothing, so neither contributes a granted value.
 */
function readCspNonceSource(source: string): string | null {
  if (source.length < 'nonce-'.length + 3) return null;
  if (!source.startsWith("'") || !source.endsWith("'")) return null;
  const keyword = source.slice(1, -1);
  if (keyword.slice(0, 'nonce-'.length).toLowerCase() !== 'nonce-') return null;
  const value = keyword.slice('nonce-'.length);
  if (value.length === 0 || value.includes("'")) return null;
  // A nonce value is base64 (`+`/`/` or the URL-safe `-`/`_`, with optional `=`
  // padding). Anything else makes the source invalid, and a browser ignores an
  // invalid source rather than widening it, so it grants nothing here either.
  if (!/^[A-Za-z0-9+/_-]+=*$/.test(value)) return null;
  return value;
}

function isExecutableUrlAttributeValue(
  tagName: string,
  attributeName: string,
  value: string | null | undefined,
): boolean {
  if (value === null || value === undefined) return false;
  const normalized = value.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase();
  if (normalized.startsWith('javascript:') || normalized.startsWith('vbscript:')) {
    return true;
  }
  if (!normalized.startsWith('data:')) return false;
  if (!isScriptCapableDataUrl(normalized)) return false;

  // Script-capable data: documents execute only where the element navigates or
  // embeds a document. Image and media contexts treat the same bytes as an
  // image, so `data:image/svg+xml` in an <img> stays a legitimate asset.
  if (
    attributeName === 'href' ||
    attributeName === 'xlink:href' ||
    attributeName === 'action' ||
    attributeName === 'formaction'
  ) {
    return true;
  }
  return (
    DOCUMENT_EMBEDDING_TAG_NAMES.has(tagName) &&
    (attributeName === 'src' || attributeName === 'data')
  );
}

const DOCUMENT_EMBEDDING_TAG_NAMES = new Set([
  'embed',
  'frame',
  'iframe',
  'object',
  'script',
]);

function isScriptCapableDataUrl(value: string): boolean {
  const mediaType = value.slice('data:'.length).split(/[;,]/, 1)[0]?.trim() ?? '';
  return (
    mediaType === 'text/html' ||
    mediaType === 'application/xhtml+xml' ||
    mediaType === 'image/svg+xml' ||
    mediaType === 'text/javascript' ||
    mediaType === 'application/javascript' ||
    mediaType === 'application/ecmascript' ||
    mediaType === 'text/ecmascript'
  );
}
