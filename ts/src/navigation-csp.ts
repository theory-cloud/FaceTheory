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
 * The shape of the markup a navigation screen reads, as a value.
 *
 * - `parsed-serialized` — markup a document parser produced and serialized
 *   (`outerHTML`, `innerHTML`). An HTML serializer escapes every `&` it writes as
 *   `&amp;`, so the only character references such markup can carry are the five
 *   the serializer itself emits, and a reference that resolves an attribute value
 *   is never present: the parser resolved it before serializing.
 * - `fetched-bytes` — a response body, as received. Attribute values still carry
 *   their character references here: `href="javascript&#58;alert(1)"` is inert to a
 *   raw scan and becomes the executable `javascript:` URL the instant a parser
 *   resolves it.
 *
 * A body whose attribute values carry no character reference at all is
 * indistinguishable from serialized markup under this scan, and it does not need
 * to be distinguishable: with no reference to resolve, the two readings are the
 * same value.
 */
export type FaceNavigationCspMarkupShape = 'parsed-serialized' | 'fetched-bytes';

/**
 * The screening verdict an injectable content slice carries.
 *
 * A snapshot on its own cannot be screened after the fact: the question a screen
 * answers — *would the destination's own policy have blocked this?* — needs the
 * destination's policy, and only the caller that read the response has it. So the
 * trust boundary is a verdict, recorded by a producer that had the policy and
 * required before anything is injected:
 *
 * - `screened` — the destination declared a policy, it was read, and this content
 *   cleared it. The policy travels with the verdict so the sink can screen again.
 * - `no-destination-policy` — the destination declared none, so nothing constrains
 *   what it serves. This is a verdict, not a skip: the producer looked and found
 *   nothing to enforce.
 *
 * Absent, neither holds: nobody looked. That is not a third verdict a sink may
 * accept — it is the state `<sink>` refuses, naming the two compositions that
 * record one.
 */
export type FaceNavigationCspScreening = 'screened' | 'no-destination-policy';

/** The verdict fields an injectable content slice carries alongside its content. */
export interface FaceNavigationCspScreenVerdict {
  /** The destination policy this content cleared. Present only when `cspScreening` is `'screened'`. */
  csp?: FaceCspInlinePolicy;
  /** The verdict the producer recorded, or absent when no producer recorded one. */
  cspScreening?: FaceNavigationCspScreening;
}

/**
 * Screens a content slice against a destination `Content-Security-Policy` header
 * and returns the verdict the slice must carry from then on.
 *
 * `null` — and an empty or blank header — means the destination declared no
 * policy, so the verdict is `no-destination-policy` rather than a screen with
 * nothing to read. A header that does declare a policy screens the content, and a
 * violation throws before the caller can attach the verdict: a snapshot that
 * fails the screen is never constructible through this function.
 *
 * This is the one place a verdict is produced, so `fetchFaceNavigationSnapshot`,
 * `parseFaceNavigationSnapshot` and `snapshotFaceDocument` cannot drift into
 * recording different verdicts for the same destination.
 */
export function screenFaceNavigationCspContent(
  content: FaceCspSnapshotContent,
  contentSecurityPolicy: string | null | undefined,
): { csp?: FaceCspInlinePolicy; cspScreening: FaceNavigationCspScreening } {
  const policy = cspInlinePolicyFromHeader(contentSecurityPolicy);
  if (policy === null) return { cspScreening: 'no-destination-policy' };
  validateFaceNavigationCspSnapshot(content, policy);
  return { csp: policy, cspScreening: 'screened' };
}

/**
 * The injection guard: refuses an injectable content slice that carries no
 * screening verdict, and re-screens every slice it does admit.
 *
 * Re-screening at the sink is deliberate. A snapshot is a plain mutable object, so
 * screening when it was produced and injecting later is a time-of-check/
 * time-of-use gap; the bytes reach the document here, so the destination policy is
 * enforced here. The screen is idempotent — it is the same pure reading of the
 * same strings — so a snapshot that passed once passes again, and one mutated into
 * a violation after the screen is refused rather than revived.
 *
 * `contentSecurityPolicy` lets the sink caller declare the destination policy
 * itself, which is the second composition that records a verdict: a consumer that
 * read the response without going through `fetchFaceNavigationSnapshot` passes the
 * header it already holds instead of a pre-recorded verdict.
 */
export function ensureFaceNavigationCspScreening(
  content: FaceCspSnapshotContent,
  verdict: FaceNavigationCspScreenVerdict,
  options: {
    /** The destination header value the sink caller is declaring, if any. */
    contentSecurityPolicy?: string | null;
    /** The sink the refusal is attributed to, for the message. */
    sink: string;
  },
): void {
  if (options.contentSecurityPolicy !== undefined) {
    const policy = cspInlinePolicyFromHeader(options.contentSecurityPolicy);
    if (policy !== null) validateFaceNavigationCspSnapshot(content, policy);
    return;
  }

  if (verdict.csp !== undefined) {
    if (verdict.cspScreening !== 'screened') {
      throw new Error(
        `FaceTheory SPA navigation refused to inject content whose screening verdict disagrees with itself at ${options.sink}: a destination policy is recorded without the 'screened' verdict, so the content may have cleared a policy it was never screened against`,
      );
    }
    validateFaceNavigationCspSnapshot(content, verdict.csp);
    return;
  }

  // A destination that declared no policy constrains nothing: the content is what
  // that destination itself would have served.
  if (verdict.cspScreening === 'no-destination-policy') return;

  throw new Error(
    `FaceTheory SPA navigation refused to inject content with no destination-policy verdict at ${options.sink}: nothing has decided whether this content is what the destination's Content-Security-Policy permits, and content a destination policy blocks must not be revived under a weaker shell policy. Record a verdict where the destination response is read — parseFaceNavigationSnapshot(html, { contentSecurityPolicy }) or snapshotFaceDocument(document, { contentSecurityPolicy }) — or declare the policy at the sink: applyFaceNavigationSnapshot(snapshot, { contentSecurityPolicy }). Pass null when the destination declared no Content-Security-Policy.`,
  );
}

/**
 * The character references an HTML serializer writes into an attribute value, and
 * therefore the only ones serialized parsed markup can carry.
 *
 * Evidence: setting one attribute to `a&b`, `a<b`, `a>b`, `a"b`, `a\u00A0b`,
 * `a'b`, `a&#58;b`, and `a&colon;b` and reading `outerHTML` yields `&amp;`, `&lt;`,
 * `&gt;`, `&quot;`, `&nbsp;`, and the literal `'`, `&#58;`, `&colon;` (serialized as
 * `&amp;#58;` and `&amp;colon;`) — the same in jsdom and in Google Chrome
 * 159.0.8154.59 headless.
 */
const SERIALIZER_CHARACTER_REFERENCES = ['amp;', 'gt;', 'lt;', 'nbsp;', 'quot;'];

/** Where a caller whose input this scan cannot read is sent instead. */
const UNREADABLE_INPUT_REMEDY =
  'parse the input first (`parseFaceNavigationSnapshot(html)`) and screen the parsed snapshot — ' +
  '`validateFaceNavigationCspSnapshot` screens exactly the content `applyFaceNavigationSnapshot` injects';

/**
 * Reports the shape of markup a navigation screen is being asked about, which is
 * the signal the scan previously had to assume away.
 *
 * A character reference an HTML serializer never writes (`&#58;`, `&colon;`,
 * `&#x3A;`, …) can only be there if no parser has resolved it, so its presence is
 * the marker of fetched bytes. This is what `validateFaceNavigationCspDocument`
 * reads to decide whether a value has to be decoded before it is compared.
 */
export function faceNavigationCspMarkupShape(html: string): FaceNavigationCspMarkupShape {
  for (const startTag of scanHtmlStartTags(String(html ?? ''))) {
    for (const attribute of scanHtmlAttributes(startTag.attrs)) {
      if (findUnserializedCharacterReference(attribute.value ?? '') !== null) {
        return 'fetched-bytes';
      }
    }
  }
  return 'parsed-serialized';
}

/**
 * Refuses same-origin HTML that carries active content the destination CSP would
 * have blocked. SPA navigation injects a snapshot into the active document, and
 * fetch cannot install the destination response's CSP headers, so inline event
 * handlers, executable URLs, `iframe srcdoc` documents, and
 * destination-disallowed inline styles would run under the shell's weaker policy.
 * A destination that complies with its own policy passes unchanged.
 *
 * Serialized parsed markup is the input this scan is written for, and the screen
 * no longer assumes it. Attribute values are read the way a parser leaves them, so
 * a value that still carries a character reference no serializer writes is fetched
 * bytes — and there the raw reading is the wrong one: `href="javascript&#58;…"`
 * passes a raw scan and becomes an executable URL once it is parsed and injected.
 * Each such value is resolved the way a parser resolves it before it is compared,
 * and any reference this decoder cannot resolve is refused, because then the scan
 * cannot say what value the parser would produce. So the two ways a caller can
 * arrive with a response body both fail shut:
 *
 * - Every reference the decoder covers (`&#58;`, `&#047;`, `&#x2F;`, `&sol;`, …) is
 *   decoded first, and the decoded value is what the executable-URL, `type`, and
 *   nonce comparisons see.
 * - A reference outside that set (`&colon;`, which is not one of the references a
 *   compared value can contain) raises a contract error naming the parse-then-screen
 *   path, rather than passing a value no comparison has actually read.
 *
 * The framework's own navigation path never needs the second outcome: it parses
 * first (`parseFaceNavigationSnapshot`) and screens the result with
 * `validateFaceNavigationCspSnapshot`, and `faceNavigationCspMarkupShape` reports
 * the shape of what a caller holds before it asks.
 *
 * Every attribute value is decoded **exactly once**, on every path, because once
 * is what a browser does. The decode happens here, at the boundary that reads the
 * input — `resolveFetchedBytesAttributeValue`, below — and the comparisons
 * downstream read the value it produced. A second decode further in is not a
 * browser reading: `nonce="ab&#38;#99;d"` is `ab&#99;d` after one pass and `abcd`
 * only after two, and `type="text&#38;#47;javascript"` is the inert
 * `text&#47;javascript` after one pass and the executable `text/javascript` after
 * two. So the comparisons must not decode again, and the tests that pin this read
 * chained references in both directions.
 */
export function validateFaceNavigationCspDocument(
  html: string,
  policy: FaceCspInlinePolicy,
): void {
  // The screen reads markup, and a caller that hands it anything else is asking a
  // question this scan does not answer: `String()` on a `Document`, a `Response`, or
  // an array yields text with no start tags, which reads as "nothing to refuse" —
  // an admission nobody asked for. It is a contract error, not a pass.
  if (typeof html !== 'string') {
    throw new Error(
      `FaceTheory SPA navigation refused to screen markup that is not a string (received ${describeValue(html)}): pass the serialized markup string, or the parsed snapshot to validateFaceNavigationCspSnapshot — ${UNREADABLE_INPUT_REMEDY}`,
    );
  }

  if (
    policy.inlineScriptsAllowed &&
    policy.inlineEventHandlersAllowed &&
    policy.inlineStylesAllowed
  ) {
    return;
  }

  // A refusal the screen's own rules produce is the specific answer and keeps
  // priority, wherever in the document it comes from, so an unresolvable reference
  // is recorded and raised only if the whole document would have been admitted.
  // That is the one case this scan cannot answer for: an attribute value it cannot
  // resolve is a value it cannot compare, so the document is refused rather than
  // screened on a reading no parser agreed to.
  let unreadable: string | null = null;
  for (const startTag of scanHtmlStartTags(html)) {
    const tagName = startTag.tagName.toLowerCase();
    const scanned = Array.from(scanHtmlAttributes(startTag.attrs)).map(
      resolveFetchedBytesAttributeValue,
    );
    validateFaceNavigationCspStartTag(
      tagName,
      scanned.map((resolved) => resolved.attribute),
      policy,
      scriptShapeOf(startTag),
    );
    for (const resolved of scanned) {
      if (resolved.unresolved === null || unreadable !== null) continue;
      unreadable = `FaceTheory SPA navigation refused to screen attribute "${resolved.attribute.name}" on <${tagName}>: it carries the character reference "${resolved.unresolved}", which no HTML serializer writes and this screen cannot resolve, so it cannot read the value a parser would produce for it — ${UNREADABLE_INPUT_REMEDY}`;
    }
  }
  if (unreadable !== null) throw new Error(unreadable);
}

interface ResolvedFetchedBytesAttribute {
  /** The attribute as the comparisons must read it. */
  readonly attribute: HtmlAttribute;
  /** The reference this scan cannot resolve, when the value carries one. */
  readonly unresolved: string | null;
}

/**
 * The attribute value a parser would produce, for a value that still carries a
 * character reference no serializer writes — `null` when it carries none — plus the
 * reference the decoder cannot resolve, when there is one. A value carrying only
 * resolvable references is decoded here, so the comparisons read the value a parser
 * would have produced; a value carrying an unresolvable one is left as it is, and
 * the caller decides after the screen's own rules have had their say.
 *
 * This is the *only* decode on the path. `decodeHtmlAttributeValue` is a single
 * pass, which is what a browser performs, so decoding again anywhere downstream
 * would hand a comparison a value no browser produces.
 */
function resolveFetchedBytesAttributeValue(
  attribute: HtmlAttribute,
): ResolvedFetchedBytesAttribute {
  const value = attribute.value ?? '';
  const unresolved = findUndecodableCharacterReference(value);
  const decoded = decodeHtmlAttributeValue(value);
  if (decoded === value) return { attribute, unresolved };
  return {
    attribute: { name: attribute.name, value: decoded },
    unresolved,
  };
}

/**
 * The first character reference a serializer would not have written, or `null`.
 *
 * This is the shape signal: a reference a serializer never writes cannot survive
 * serialization, so its presence means no parser has resolved this value yet.
 */
function findUnserializedCharacterReference(value: string): string | null {
  return firstUnserializedCharacterReference(value, () => true);
}

/**
 * The first character reference a serializer would not have written and the decoder
 * cannot resolve, or `null`.
 *
 * "Resolvable" is read from the decoder itself rather than from a second table: a
 * reference is resolvable when decoding a value that starts with it changes that
 * first character. That keeps this screen and `decodeHtmlAttributeValue` from
 * disagreeing about what can be read.
 */
function findUndecodableCharacterReference(value: string): string | null {
  return firstUnserializedCharacterReference(
    value,
    (tail) => decodeHtmlAttributeValue(tail) === tail,
  );
}

/**
 * Walks an attribute value's character references and returns the first one a
 * serializer would not have written that `isWanted` accepts, or `null`.
 *
 * Both readings of "the input is fetched bytes" walk the same references in the
 * same order; only the test each reference has to pass differs, so they share this
 * walk instead of drifting apart.
 */
function firstUnserializedCharacterReference(
  value: string,
  isWanted: (tail: string) => boolean,
): string | null {
  if (!value.includes('&')) return null;
  let cursor = 0;
  while (cursor < value.length) {
    const ampersand = value.indexOf('&', cursor);
    if (ampersand === -1) return null;
    const tail = value.slice(ampersand);
    if (SERIALIZER_CHARACTER_REFERENCES.some((name) => tail.startsWith(`&${name}`))) {
      cursor = ampersand + 1;
      continue;
    }
    if (isWanted(tail)) {
      // Bounded, so the message stays readable on a long attribute value.
      const match = /^&[#A-Za-z0-9]{1,10};?/.exec(tail);
      return match === null ? tail.slice(0, 11) : match[0];
    }
    cursor = ampersand + 1;
  }
  return null;
}

/** A short, safe description of a value that is not markup. */
function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') {
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    // An anonymous or plain object is described by what it is, not by the name
    // `Object`; a `Document` or a `Response` is worth naming exactly.
    if (typeof name !== 'string' || name.length === 0 || name === 'Object') {
      return 'an object';
    }
    return `a ${name}`;
  }
  return `a ${typeof value}`;
}

/**
 * Screens the parsed snapshot content that `applyFaceNavigationSnapshot` will
 * inject. Attribute values have already been decoded by the destination parse, so
 * character-reference encodings of `javascript:`/`data:` URLs cannot survive this
 * screen, and the document/body attributes that are applied with `setAttribute`
 * are screened alongside the serialized markup.
 *
 * The markup it screens is serializer output, which is why this is the entry point
 * a caller holding a response body is sent to: `parseFaceNavigationSnapshot` parses
 * first, so the values compared here are the values a parser produced. The
 * document/body attributes arrive already decoded and are screened as they are;
 * the three markup strings go through `validateFaceNavigationCspDocument`, which
 * reads their shape and decodes a value that still carries a reference, or refuses
 * one it cannot resolve.
 *
 * Either way each value is decoded exactly once, by the boundary that read it:
 * here the destination parse decoded it, and there the fetched-bytes resolution
 * does. Neither this screen nor the comparisons it calls decode a value a second
 * time, because a second pass produces a value no browser produces.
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
  // value, and the attribute values this helper receives are parsed — one decode
  // has already happened, at the boundary that owns it (see
  // `validateFaceNavigationCspDocument`, which resolves a fetched-bytes value
  // exactly once). `nonce="a&#47;b"` therefore arrives here as the nonce `a/b`, and
  // a policy granting `a/b` ran that script at the destination, so it is not a
  // violation this screen can attribute to the page it served.
  //
  // Decoding here as well would be a *second* decode, and a second decode is not a
  // browser reading: `nonce="ab&#38;#99;d"` is `ab&#99;d` after one pass — seven
  // characters, `&` then the literal text `#99;` — and only a second pass turns
  // that into `abcd`. One pass is what a browser does, so one pass is what the
  // comparison reads; the double decode admitted inline script under a nonce the
  // destination policy granted to a *different* value.
  //
  // The comparison is still exact, untrimmed, and case-sensitive against the
  // values the deciding directive names, so any other value is still refused.
  // An empty attribute grants nothing.
  if (nonce.length === 0) return true;
  return !(policy.scriptNonceSources ?? []).includes(nonce);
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
 * The parse is not done here. The value arrives already parsed — one decode, at the
 * boundary that owns it (`validateFaceNavigationCspDocument` resolving a
 * fetched-bytes value exactly once) — and a second decode at this step is not a
 * browser reading. `type="text&#38;#47;javascript"` is `text&#47;javascript` after
 * one pass: not the executable `text/javascript`, and not a type any engine runs, so
 * the element is the inert data block a browser treats it as. Only a second pass
 * produced `text/javascript` and refused content the destination was serving.
 *
 * A `type` that is absent or empty names the classic script and stays executable,
 * exactly as it was before: that is the element shape the screen refuses most
 * of all.
 *
 * The whitespace a MIME essence ignores is ASCII whitespace, not what
 * `String.prototype.trim` removes. `trim()` also strips U+00A0 NO-BREAK SPACE, which
 * is not whitespace to a MIME parser, so `type="text/javascript\u00A0"` used to read
 * as `text/javascript` and be refused as an executable classic script — while a
 * browser reads it as a media type no engine executes. Google Chrome 159.0.8154.59
 * headless, appending one inline script per spelling: `text/javascript` and
 * `text/javascript ` (ASCII space) run; `text/javascript\u00A0` and
 * `\u00A0text/javascript` do not, and neither do the parameterised spellings below.
 * jsdom agrees on the `type` property. Trimming only TAB, LF, FF, CR, and SPACE keeps
 * the refusal on what a browser executes and stops refusing an inert data block.
 */
function readScriptMediaType(type: string | null): string {
  if (type === null) return '';
  const essence = type.split(';', 1)[0] ?? '';
  return trimAsciiWhitespace(essence).toLowerCase();
}

/** Strips leading and trailing ASCII whitespace: TAB, LF, FF, CR, SPACE. */
function trimAsciiWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isAsciiWhitespaceCode(value.charCodeAt(start))) start += 1;
  while (end > start && isAsciiWhitespaceCode(value.charCodeAt(end - 1))) end -= 1;
  return value.slice(start, end);
}

function isAsciiWhitespaceCode(code: number): boolean {
  return code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d || code === 0x20;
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
