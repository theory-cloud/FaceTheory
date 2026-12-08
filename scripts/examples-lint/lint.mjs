#!/usr/bin/env node
// examples-lint — the shared example invariant gate.
//
// The examples are the reference curriculum: a pattern that ships here is copied
// into deployments. This gate refuses four shapes that must never appear in an
// example, and each invariant is shared with the AppTheory and TableTheory
// example linters so an adopter sees the same rules whatever framework they read:
//
//   1. no-unauthenticated-mutation  - a mutating HTTP method without an auth check
//   2. no-public-test-seam          - a public test/debug route without env gating
//   3. no-middleware-skipping-route - an app-backed HTTP server that answers
//                                     requests without going through the pipeline
//   4. no-hardcoded-authorized-guard - an "authorized"/"ok" gate that no
//                                      acceptance decision produced
//
// What this is: a deterministic, dependency-free source check over the example
// tree. What this is not: a semantic analyzer. It matches the shapes the
// invariants forbid, and an example that legitimately needs one of those shapes
// must say so out loud with a reasoned annotation:
//
//   // examples-lint-allow: <rule-id> - <why this example is the exception>
//   // examples-lint-allow-file: <rule-id> - <why this whole file is the exception>
//
// The annotation is per rule, per line, and needs a reason; the self-test proves
// a bare annotation does not silence anything.
//
// An annotation is only honoured as its own line comment in code: the `//` must
// be the first thing on the line, and the line must begin in code rather than in
// a comment, a string, a template literal, or markup. That matters because a
// suppression is a reviewable exemption, not a substring: a documentation string
// or a block comment that happens to spell the marker must never silence an
// invariant for a whole file. `scanLineStates` below does the actual source-state
// parse (line and block comments, quoted strings, template literals with their
// `${ … }` interpolations, regular-expression literals, and — for the extensions
// that carry them — JSX element regions and Svelte markup, of which only
// `<script>` content is code. A comment inside markup (`<!-- … -->`, a CDATA
// section, or a bogus comment) is framed as a comment, so an apostrophe in its
// text cannot open an attribute quote that would reclassify the rest of the file
// — including a whole `<script>` — as markup and silently refuse its
// annotations. Every physical line gets exactly one start state,
// including a line that a string or template line continuation swallows: the
// states are indexed by physical line, so a newline that went unrecorded would
// slide every later line onto its predecessor and read literal text as code. A
// CRLF file keeps its carriage return on every physical line unless it is
// stripped, and a `.` does not match a carriage return, so the line text is
// stripped of trailing carriage returns without changing the line count. The
// scan fails closed: a construct it cannot place in code is treated as non-code,
// so a marker there simply cannot exempt.
// Every honoured exemption is enumerable through `--json` (`annotations`), so a
// reviewer can audit the live set instead of trusting that nobody quietly
// widened it.
//
// Usage:
//   node scripts/examples-lint/lint.mjs            # scan the example tree
//   node scripts/examples-lint/lint.mjs --json     # machine-readable findings
//   node scripts/examples-lint/lint.mjs --path <dir-or-file> [--path ...]

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RULES = [
  {
    id: 'no-unauthenticated-mutation',
    summary:
      'a mutating HTTP method must be gated by an authentication/authorization check',
    /**
     * Mutating methods are the classic example-grade hole: a "demo" POST that
     * writes state with no principal. Either verify a credential in the handler
     * or keep the example read-only.
     */
    check(file) {
      const findings = [];
      for (const line of matchingLines(file, MUTATING_METHOD_PATTERNS)) {
        if (file.hasAcceptanceCheck) continue;
        findings.push(finding(file, line, RULES[0].id));
      }
      return findings;
    },
  },
  {
    id: 'no-public-test-seam',
    summary:
      'a test/debug seam must be env-gated or kept out of the example surface',
    /**
     * Public /_test, /_debug, /_state routes ship as unauthenticated mutation or
     * data seams. An example may keep one only behind an explicit environment
     * gate, so a deployed copy is inert by default.
     */
    check(file) {
      const findings = [];
      for (const line of matchingLines(file, TEST_SEAM_PATTERNS)) {
        if (file.hasEnvironmentGate) continue;
        findings.push(finding(file, line, RULES[1].id));
      }
      return findings;
    },
  },
  {
    id: 'no-middleware-skipping-route',
    summary:
      'an app-backed example server must route every request through the framework pipeline',
    /**
     * A server that builds a FaceTheory app but answers HTTP itself never enters
     * the pipeline: no security headers, no CSP, no observability, no ISR. Static
     * file servers that build no app are out of scope by construction, and so is
     * the question of whether *one branch* of a delegating server answers by
     * itself - that is a review question no text rule can settle, which is why
     * this rule refuses the unambiguous shape (a server that never delegates).
     */
    check(file) {
      if (!file.importsFaceApp) return [];
      if (!file.hasHttpServer) return [];
      if (file.usesPipelineEntry) return [];
      return matchingLines(file, HTTP_SERVER_PATTERNS).map((line) =>
        finding(file, line, RULES[2].id),
      );
    },
  },
  {
    id: 'no-hardcoded-authorized-guard',
    summary:
      'an authorized/ok gate must be produced by an acceptance decision',
    /**
     * `state: 'authorized'` and `ok: true` literals teach adopters to fake a
     * gate. Either resolve the decision from a credential in the same file or
     * annotate why the example is intentionally a host-side stub.
     */
    check(file) {
      const findings = [];
      for (const line of matchingLines(file, HARDCODED_GUARD_PATTERNS)) {
        if (file.hasAcceptanceCheck) continue;
        findings.push(finding(file, line, RULES[3].id));
      }
      return findings;
    },
  },
  {
    id: 'no-wildcard-bind',
    summary:
      'a runnable example server must bind a loopback interface explicitly',
    /**
     * `server.listen(port)` binds the wildcard address while the example tells
     * the reader to open `http://localhost:<port>`: the journey works, and the
     * server is reachable from every interface on the host in the meantime. An
     * example is copy-pasted into deployments, so this rule requires the bind
     * host to be a loopback literal — `'127.0.0.1'`, `'::1'` (or `'[::1]'`), or
     * `'localhost'` — either as `listen(port, host, cb)` or as a `host:` entry
     * in the `listen({ … })` options object. A wildcard (`'0.0.0.0'`, `'::'`,
     * `''`), an environment-derived host, or a bare identifier is refused: an
     * example that really needs a non-loopback bind annotates the line.
     *
     * This invariant is FaceTheory-local. It is not one of the four invariants
     * the framework shares with AppTheory and TableTheory; it exists because
     * this repository ships runnable example servers as part of its contract.
     */
    check(file) {
      const findings = [];
      for (const call of findListenCalls(file)) {
        if (classifyListenHost(call.args) === null) continue;
        findings.push(finding(file, call.line, 'no-wildcard-bind'));
      }
      return findings;
    },
  },
];

export const RULE_IDS = RULES.map((rule) => rule.id);

const ANNOTATION_RE =
  /examples-lint-allow:\s*([a-z0-9-]+)\s*(?:-|:)\s*(\S.*)$/;
const FILE_ANNOTATION_RE =
  /examples-lint-allow-file:\s*([a-z0-9-]+)\s*(?:-|:)\s*(\S.*)$/;
const MIN_ANNOTATION_REASON = 12;

/**
 * The lexical state a source line begins in. Only `code` can hold a line
 * comment, so only `code` can hold an annotation.
 */
export const LINE_STATE = Object.freeze({
  code: 'code',
  comment: 'comment',
  string: 'string',
  template: 'template',
  regex: 'regex',
  markup: 'markup',
});

/**
 * Returns the text a line contributes as a line comment, or `null` when the line
 * is not an own-line line comment. Only an own-line `//` counts: the marker is an
 * exemption a reviewer reads in the source, never a substring of a string
 * literal, a block comment, or trailing code.
 *
 * An own-line `//` is necessary but not sufficient. `readSourceFile` also
 * requires `scanLineStates` to classify the line as code, which is what keeps
 * template-literal text, block-comment bodies, JSX children, and Svelte markup
 * from becoming annotations.
 */
export function lineCommentText(line) {
  const trimmed = stripTrailingCarriageReturns(String(line ?? '')).trimStart();
  if (!trimmed.startsWith('//')) return null;
  return trimmed.slice(2);
}

/**
 * Drops the carriage returns a CRLF file leaves at the end of a physical line.
 *
 * The scan indexes one state per `\n`-separated physical line, so the line
 * splitting itself must stay `content.split('\n')`. That split leaves the `\r`
 * of a CRLF ending on every line, and a JavaScript `.` does not match a carriage
 * return, so an annotation pattern anchored at the end of the line (`(\S.*)$`)
 * stopped matching and every annotation in a CRLF file was silently lost — the
 * file's real exemption was refused rather than honoured. Removing the trailing
 * carriage returns here changes no line count, so the one-state-per-line
 * invariant is untouched.
 */
function stripTrailingCarriageReturns(text) {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 13) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

const JSX_EXTENSIONS = new Set(['.tsx', '.jsx']);
const SVELTE_EXTENSIONS = new Set(['.svelte']);
const WORD_CHARACTER = /[A-Za-z0-9_$]/;

/**
 * Characters and words after which a `/` begins a regular expression and a `<`
 * may begin a JSX element: the positions where an operand is expected. Anything
 * else — an identifier, a closing bracket, a literal — is a division or a
 * comparison, so no new construct opens there.
 */
const EXPRESSION_START_CHARACTERS = new Set([
  '',
  '(',
  ',',
  '=',
  ':',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  '[',
  ';',
  '<',
  '>',
  '+',
  '-',
  '*',
  '/',
  '%',
  '~',
  '^',
]);
const EXPRESSION_START_WORDS = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
]);

function stateNameOfFrame(frame) {
  switch (frame.kind) {
    case 'lineComment':
    case 'blockComment':
    case 'markupComment':
      return LINE_STATE.comment;
    case 'string':
      return LINE_STATE.string;
    case 'template':
      return LINE_STATE.template;
    case 'regex':
      return LINE_STATE.regex;
    case 'element':
    case 'markup':
    case 'style':
      return LINE_STATE.markup;
    default:
      return LINE_STATE.code;
  }
}

function startsExpression(previousSignificant, word) {
  if (previousSignificant === '') return true;
  if (EXPRESSION_START_CHARACTERS.has(previousSignificant)) return true;
  return EXPRESSION_START_WORDS.has(word);
}

function isElementStart(source, index, previousSignificant, word) {
  const next = source[index + 1];
  if (next === undefined) return false;
  if (next !== '>' && !/[A-Za-z]/.test(next)) return false;
  return startsExpression(previousSignificant, word);
}

function startTag(source, index) {
  const rest = source.slice(index + 1);
  const closing = rest.startsWith('/');
  const body = closing ? rest.slice(1) : rest;
  const name = /^[A-Za-z][\w:.-]*/.exec(body);
  return { closing, selfClosing: false, quote: null, name: name ? name[0] : '' };
}

/**
 * Recognizes the markup regions a browser tokenizes as text rather than as tags,
 * and returns the frame that carries them plus the delimiter length consumed at
 * `index` (a `<`). An HTML comment (`<!-- … -->`), a CDATA section
 * (`<![CDATA[ … ]]>`), and a bogus comment (`<!…` or `<?…`) all keep their
 * content out of the tag stream, so an apostrophe or quote inside their text
 * cannot open an attribute quote that would swallow the rest of the file — which
 * is how a Svelte markup comment used to reclassify every later `<script>` as
 * markup and silently lose the script's annotations.
 *
 * Each frame kind closes the way a browser closes it: `-->` and `--!>` for a
 * comment (plus the abrupt `<!-->` and `<!--->` forms, which close it at once),
 * `]]>` for CDATA, and the first `>` for a bogus comment. Unterminated regions
 * run to the end of the file, which is also what a browser does, and keeps the
 * classification fail-closed.
 */
function markupRegionAt(source, index) {
  if (source.startsWith('<!--', index)) {
    return { frame: { close: 'comment', kind: 'markupComment', opened: false }, length: 4 };
  }
  if (source.startsWith('<![CDATA[', index)) {
    return { frame: { close: 'cdata', kind: 'markupComment' }, length: 9 };
  }
  const next = source[index + 1];
  if (next === '!' || next === '?') {
    return { frame: { close: 'bogus', kind: 'markupComment' }, length: 2 };
  }
  return null;
}

/**
 * Classifies the state each line of a source file begins in, so an annotation can
 * be bound to real code. The scan tracks line and block comments, single- and
 * double-quoted strings, template literals (including `${ … }` interpolations),
 * regular-expression literals, and — for `.tsx`/`.jsx` and `.svelte` — JSX
 * element regions and Svelte markup, of which only `<script>` content is code.
 *
 * The returned array holds exactly one entry per physical line of `content`:
 * `result[i]` is the state the line `content.split('\n')[i]` begins in, and
 * `result.length === content.split('\n').length`. A newline swallowed by a string,
 * template, regex, or quoted-attribute line continuation therefore records the
 * continued line's state too, so the caller may index the two arrays in step.
 *
 * The scan is deliberately conservative. It reports non-code whenever it cannot
 * place a character in code: an unterminated construct, a TypeScript generic
 * arrow that reads as a tag, or JSX expression content all land on non-code. A
 * marker there therefore fails closed and cannot suppress a finding; it can only
 * refuse to exempt, which is the safe direction.
 */
export function scanLineStates(relativePath, content) {
  const extension = path.extname(String(relativePath ?? '')).toLowerCase();
  const jsxEnabled = JSX_EXTENSIONS.has(extension);
  const svelte = SVELTE_EXTENSIONS.has(extension);
  const source = String(content ?? '');
  const states = [];
  const stack = [{ kind: svelte ? 'markup' : 'code' }];
  let index = 0;
  let previousSignificant = '';
  let word = '';

  const report = () => stateNameOfFrame(stack[stack.length - 1]);

  const advance = (count) => {
    index += count;
  };

  /**
   * Records the state of the physical line that begins after a newline. The
   * returned array is indexed by physical line, so *every* newline must call this
   * exactly once — including a newline that a string, template literal, regular
   * expression, or quoted attribute swallows as a line continuation. A newline
   * that advances without a push would leave the array one entry short and slide
   * every later line's state onto its predecessor, so a line of literal text
   * would be read as code and an annotation inside it would be honoured.
   */
  const startPhysicalLine = () => {
    states.push(report());
  };

  /**
   * Steps over a backslash and the character it escapes. A backslash as the last
   * character of a line continues a string, template literal, regular expression,
   * or quoted attribute onto the next physical line. The construct stays open, so
   * the next line begins in that construct's state — recorded here, because this
   * loop step is the only place a newline is consumed without reaching the
   * newline branch below.
   */
  const skipEscapedCharacter = () => {
    advance(1); // the backslash itself
    if (source[index] === '\r' && source[index + 1] === '\n') {
      advance(2);
      startPhysicalLine();
      return;
    }
    if (source[index] === '\n') {
      advance(1);
      startPhysicalLine();
      return;
    }
    advance(1);
  };

  startPhysicalLine();

  const finishTag = (frame) => {
    if (frame.tag.closing) {
      frame.depth -= 1;
      if (frame.depth <= 0) stack.pop();
      else frame.submode = 'markup';
      return;
    }
    if (frame.tag.selfClosing) {
      if (frame.depth === 0) stack.pop();
      return;
    }
    frame.depth += 1;
    const name = frame.tag.name.toLowerCase();
    if (svelte && (name === 'script' || name === 'style')) {
      stack.pop();
      stack.push({ kind: name === 'script' ? 'code' : 'style' });
      return;
    }
    frame.submode = 'markup';
  };

  while (index < source.length) {
    const frame = stack[stack.length - 1];
    const character = source[index];

    if (character === '\n') {
      // A line comment, an *unescaped* quote, and a regex all end with the line.
      // An escaped newline never reaches here: the escape branches above consume
      // it and record the next line's state themselves.
      if (
        frame.kind === 'lineComment' ||
        frame.kind === 'string' ||
        frame.kind === 'regex'
      ) {
        stack.pop();
      }
      advance(1);
      startPhysicalLine();
      continue;
    }

    if (frame.kind === 'lineComment') {
      advance(1);
      continue;
    }

    if (frame.kind === 'blockComment') {
      if (character === '*' && source[index + 1] === '/') {
        stack.pop();
        advance(2);
        continue;
      }
      advance(1);
      continue;
    }

    if (frame.kind === 'markupComment') {
      if (frame.close === 'bogus') {
        if (character === '>') stack.pop();
        advance(1);
        continue;
      }
      if (frame.close === 'cdata') {
        if (source.startsWith(']]>', index)) {
          stack.pop();
          advance(3);
          continue;
        }
        advance(1);
        continue;
      }
      if (!frame.opened) {
        // The two abrupt-closing forms: `<!-->` and `<!--->` end the comment at
        // once, so a real tag that follows them stays code.
        frame.opened = true;
        if (character === '>') {
          stack.pop();
          advance(1);
          continue;
        }
        if (character === '-' && source[index + 1] === '>') {
          stack.pop();
          advance(2);
          continue;
        }
      }
      if (source.startsWith('-->', index)) {
        stack.pop();
        advance(3);
        continue;
      }
      if (source.startsWith('--!>', index)) {
        stack.pop();
        advance(4);
        continue;
      }
      advance(1);
      continue;
    }

    if (frame.kind === 'string') {
      if (character === '\\') {
        skipEscapedCharacter();
        continue;
      }
      if (character === frame.quote) stack.pop();
      advance(1);
      continue;
    }

    if (frame.kind === 'regex') {
      if (character === '\\') {
        skipEscapedCharacter();
        continue;
      }
      if (character === '[') frame.inClass = true;
      else if (character === ']') frame.inClass = false;
      else if (character === '/' && frame.inClass !== true) {
        stack.pop();
      }
      advance(1);
      continue;
    }

    if (frame.kind === 'template') {
      if (character === '\\') {
        skipEscapedCharacter();
        continue;
      }
      if (character === '`') {
        stack.pop();
        advance(1);
        continue;
      }
      if (character === '$' && source[index + 1] === '{') {
        stack.push({ kind: 'templateExpression', depth: 1 });
        advance(2);
        continue;
      }
      advance(1);
      continue;
    }

    if (frame.kind === 'markup') {
      if (character === '<') {
        const region = markupRegionAt(source, index);
        if (region) {
          stack.push(region.frame);
          advance(region.length);
          continue;
        }
        stack.push({
          kind: 'element',
          depth: 0,
          submode: 'tag',
          tag: startTag(source, index),
        });
      }
      advance(1);
      continue;
    }

    if (frame.kind === 'style') {
      if (source.slice(index, index + 7).toLowerCase() === '</style') {
        stack.pop();
        continue;
      }
      advance(1);
      continue;
    }

    if (frame.kind === 'element') {
      if (frame.submode === 'markup') {
        if (character === '<') {
          const region = markupRegionAt(source, index);
          if (region) {
            stack.push(region.frame);
            advance(region.length);
            continue;
          }
          frame.tag = startTag(source, index);
          frame.submode = 'tag';
        }
        advance(1);
        continue;
      }
      if (frame.tag.quote !== null) {
        if (character === '\\') {
          skipEscapedCharacter();
          continue;
        }
        if (character === frame.tag.quote) frame.tag.quote = null;
        advance(1);
        continue;
      }
      if (character === '"' || character === "'" || character === '`') {
        frame.tag.quote = character;
        advance(1);
        continue;
      }
      if (character === '/' && source[index + 1] === '>') {
        frame.tag.selfClosing = true;
        advance(2);
        finishTag(frame);
        continue;
      }
      if (character === '>') {
        advance(1);
        finishTag(frame);
        continue;
      }
      advance(1);
      continue;
    }

    // Code: either top-level code or the expression body of a `${ … }`.
    if (frame.kind === 'templateExpression') {
      if (character === '{') {
        frame.depth += 1;
        advance(1);
        continue;
      }
      if (character === '}') {
        frame.depth -= 1;
        advance(1);
        if (frame.depth === 0) stack.pop();
        continue;
      }
    }

    if (svelte && source.slice(index, index + 8).toLowerCase() === '</script') {
      stack.pop();
      continue;
    }

    if (character === '/' && source[index + 1] === '/') {
      stack.push({ kind: 'lineComment' });
      word = '';
      previousSignificant = '';
      advance(2);
      continue;
    }

    if (character === '/' && source[index + 1] === '*') {
      stack.push({ kind: 'blockComment' });
      advance(2);
      continue;
    }

    if (character === '"' || character === "'") {
      stack.push({ kind: 'string', quote: character });
      advance(1);
      continue;
    }

    if (character === '`') {
      stack.push({ kind: 'template' });
      advance(1);
      continue;
    }

    if (character === '/' && startsExpression(previousSignificant, word)) {
      stack.push({ kind: 'regex', inClass: false });
      advance(1);
      continue;
    }

    if (
      character === '<' &&
      jsxEnabled &&
      isElementStart(source, index, previousSignificant, word)
    ) {
      stack.push({
        kind: 'element',
        depth: 0,
        submode: 'tag',
        tag: startTag(source, index),
      });
      advance(1);
      continue;
    }

    if (/\s/.test(character)) {
      advance(1);
      continue;
    }

    if (WORD_CHARACTER.test(character)) {
      word += character;
      previousSignificant = character;
      advance(1);
      continue;
    }

    previousSignificant = character;
    word = '';
    advance(1);
  }

  return states;
}

const MUTATING_METHOD_PATTERNS = [
  /\.(?:post|put|patch|delete)\s*\(/,
  /method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)['"]/,
];
const TEST_SEAM_PATTERNS = [
  /['"`]\/_(?:test|tests|debug|state)\b/,
  /['"`]\/__[a-z0-9-]+/,
  /data-test-seam/i,
];
const HTTP_SERVER_PATTERNS = [/createServer\s*\(/];
const HARDCODED_GUARD_PATTERNS = [
  /state\s*:\s*['"]authorized['"]/,
  /ok\s*:\s*true\b/,
];

/**
 * Markers that prove the file verifies a credential rather than asserting a
 * decision. Deliberately narrow: a helper *name* is not an acceptance decision,
 * so a file that merely calls `resolveSomething` still has to use one of these
 * or annotate the exception.
 */
const ACCEPTANCE_MARKERS = [
  'acceptExampleOperatorSession(',
  'acceptOperatorSession(',
  'verifySession(',
  'verifyOperatorSession(',
];
const ENVIRONMENT_MARKERS = ['process.env.', 'import.meta.env.'];
const PIPELINE_ENTRY_MARKERS = [
  'app.handle(',
  'faceApp.handle(',
  'handleWithExampleHydrationSession(',
  'handleLambdaUrlEvent(',
  'createLambdaUrlStreamingHandler(',
  'createLambdaFunctionURLStreamingHandler(',
  'createAppTheoryFaceHandler(',
];
const FACE_APP_IMPORT_MARKERS = [
  'createFaceApp(',
  'createControlPlaneApp(',
  'createReactFace(',
  'createVueFace(',
  'createSvelteFace(',
];

const SKIP_DIRECTORIES = new Set(['node_modules', 'dist', 'dist-static']);
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.svelte'];

/**
 * A loopback bind host written as a literal. `localhost` is accepted because it
 * resolves to loopback through the hosts file on every platform FaceTheory
 * supports; anything else has to be annotated.
 */
const LOOPBACK_HOST_LITERAL =
  /^(['"`])(?:127\.0\.0\.1|::1|\[::1\]|localhost)\1$/;

const MAX_LISTEN_CALL_LINES = 12;

/**
 * Every `.listen(` call in a file, with the file line it starts on and its
 * top-level arguments. Multi-line option objects are folded back into one call
 * body so an options-shaped call is classified as a whole.
 */
export function findListenCalls(file) {
  const calls = [];
  for (let index = 0; index < file.lines.length; index += 1) {
    const first = file.lines[index];
    if (first.trimStart().startsWith('//')) continue;
    const match = /\.listen\s*\(/.exec(first);
    if (!match) continue;

    const openIndex = match.index + match[0].length - 1;
    const segments = [first.slice(openIndex + 1)];
    let depth = 1;
    let cursor = 0;
    let endLine = index;
    while (depth > 0) {
      const segment = segments[cursor];
      let consumed = 0;
      for (let position = 0; position < segment.length; position += 1) {
        const character = segment[position];
        if (character === '(' || character === '[' || character === '{') depth += 1;
        else if (character === ')' || character === ']' || character === '}') {
          depth -= 1;
          if (depth === 0) {
            consumed = position;
            break;
          }
        }
      }
      if (depth === 0) {
        segments[cursor] = segment.slice(0, consumed);
        break;
      }
      endLine = Math.min(index + cursor + 1, file.lines.length - 1);
      if (cursor + 1 >= MAX_LISTEN_CALL_LINES) break;
      cursor += 1;
      segments.push(file.lines[index + cursor] ?? '');
      endLine = index + cursor;
    }

    calls.push({
      line: index + 1,
      args: splitTopLevelArgs(segments.join('\n')),
    });
    index = endLine >= index ? endLine : index;
  }
  return calls;
}

/** Splits a call body into its top-level comma-separated arguments. */
function splitTopLevelArgs(body) {
  const args = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (const character of body) {
    if (quote !== null) {
      current += character;
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character;
      current += character;
      continue;
    }
    if (character === '{' || character === '[' || character === '(') depth += 1;
    if (character === '}' || character === ']' || character === ')') depth -= 1;
    if (character === ',' && depth === 0) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += character;
  }
  if (current.trim() !== '') args.push(current.trim());
  return args.filter((argument) => argument !== '');
}

const CALLBACK_SHAPES = [/^function\b/, /^async\b/, /=>/];

/**
 * Returns `null` when the call binds a loopback literal, otherwise a short
 * reason the finding stands. A callback in the host position counts as an
 * omitted host: `listen(port, () => …)` binds the wildcard address.
 */
export function classifyListenHost(args) {
  if (args.length === 0) return 'no-arguments';

  if (args[0].startsWith('{')) {
    const host = /(?:^|[{,\s])host\s*:\s*([^,}\n]+)/.exec(args[0]);
    if (!host) return 'missing-host';
    const value = host[1].trim();
    return LOOPBACK_HOST_LITERAL.test(value) ? null : 'non-loopback-host';
  }

  if (args.length < 2) return 'missing-host';
  const host = args[1].trim();
  if (CALLBACK_SHAPES.some((shape) => shape.test(host))) return 'missing-host';
  return LOOPBACK_HOST_LITERAL.test(host) ? null : 'non-loopback-host';
}

function finding(file, lineNumber, ruleId) {
  return {
    ruleId,
    path: file.path,
    line: lineNumber,
    lineText: file.lines[lineNumber - 1]?.trim() ?? '',
  };
}

function matchingLines(file, patterns) {
  const matches = [];
  for (let index = 0; index < file.lines.length; index += 1) {
    const line = file.lines[index];
    if (line.trimStart().startsWith('//')) continue;
    if (patterns.some((pattern) => pattern.test(line))) matches.push(index + 1);
  }
  return matches;
}

/**
 * Reads one source file into the shape the rules need: its lines, the markers
 * that make an invariant satisfied, and the annotations that exempt a line.
 *
 * An annotation is read only from a line the source-state scan places in code,
 * so a marker written inside a string, a template literal, a block comment, JSX
 * children, or Svelte markup is source content rather than an exemption.
 *
 * The scan's states are indexed by physical line, so the file's exemptions depend
 * on that count matching `content.split('\n')`. `scanLineStates` guarantees one
 * state per physical line, including lines a string or template continuation
 * swallowed; if the two ever disagree, every state is suspect and the file simply
 * loses its exemptions. That direction is deliberate: a lost exemption reports a
 * finding a reviewer can see, while a slid state would let a line of literal text
 * suppress one silently.
 */
export function readSourceFile(relativePath, content) {
  const lines = content.split('\n').map(stripTrailingCarriageReturns);
  const lineStates = scanLineStates(relativePath, content);
  const annotations = new Map();
  const fileAnnotations = new Map();
  const statesAreLineAligned = lineStates.length === lines.length;
  for (let index = 0; statesAreLineAligned && index < lines.length; index += 1) {
    if (lineStates[index] !== LINE_STATE.code) continue;
    const comment = lineCommentText(lines[index]);
    if (comment === null) continue;

    const fileMatch = FILE_ANNOTATION_RE.exec(comment);
    if (fileMatch) {
      const [, ruleId, reason] = fileMatch;
      if (
        RULE_IDS.includes(ruleId) &&
        reason &&
        reason.trim().length >= MIN_ANNOTATION_REASON
      ) {
        fileAnnotations.set(ruleId, reason.trim());
      }
      continue;
    }

    const match = ANNOTATION_RE.exec(comment);
    if (!match) continue;
    const [, ruleId, reason] = match;
    if (!RULE_IDS.includes(ruleId)) continue;
    if (!reason || reason.trim().length < MIN_ANNOTATION_REASON) continue;
    annotations.set(index + 1, { ruleId, reason: reason.trim() });
  }

  return {
    path: relativePath,
    content,
    lines,
    annotations,
    fileAnnotations,
    hasAcceptanceCheck: ACCEPTANCE_MARKERS.some((marker) =>
      content.includes(marker),
    ),
    hasEnvironmentGate: ENVIRONMENT_MARKERS.some((marker) =>
      content.includes(marker),
    ),
    importsFaceApp: FACE_APP_IMPORT_MARKERS.some((marker) =>
      content.includes(marker),
    ),
    hasHttpServer: HTTP_SERVER_PATTERNS.some((pattern) => pattern.test(content)),
    usesPipelineEntry: PIPELINE_ENTRY_MARKERS.some((marker) =>
      content.includes(marker),
    ),
  };
}

/** Applies every rule to one file, honouring a reasoned, line-scoped annotation. */
export function lintFile(file) {
  const findings = [];
  for (const rule of RULES) {
    if (file.fileAnnotations.has(rule.id)) continue;
    for (const entry of rule.check(file)) {
      const annotatedOnLine = file.annotations.get(entry.line)?.ruleId === rule.id;
      const annotatedAbove =
        file.annotations.get(entry.line - 1)?.ruleId === rule.id;
      if (annotatedOnLine || annotatedAbove) continue;
      findings.push(entry);
    }
  }
  return findings;
}

/**
 * Every honoured exemption in the scanned set, in path/line order. A suppression
 * that cannot be enumerated cannot be reviewed, so the same pass that applies the
 * annotations reports them.
 */
export function listAnnotations(file) {
  const entries = [];
  for (const [ruleId, reason] of file.fileAnnotations) {
    entries.push({ path: file.path, line: 1, scope: 'file', ruleId, reason });
  }
  for (const [line, annotation] of file.annotations) {
    entries.push({
      path: file.path,
      line,
      scope: 'line',
      ruleId: annotation.ruleId,
      reason: annotation.reason,
    });
  }
  return entries.sort(
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.line - right.line ||
      left.ruleId.localeCompare(right.ruleId),
  );
}

export function listSourceFiles(target) {
  const stats = statSync(target);
  if (stats.isFile()) return [target];

  const files = [];
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue;
      files.push(...listSourceFiles(path.join(target, entry.name)));
      continue;
    }
    if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      files.push(path.join(target, entry.name));
    }
  }
  return files.sort();
}

export function lintPaths(targets, options = {}) {
  const displayRoot = options.displayRoot ?? process.cwd();
  const findings = [];
  const annotations = [];
  for (const target of targets) {
    for (const filePath of listSourceFiles(target)) {
      const relativePath = path
        .relative(displayRoot, filePath)
        .split(path.sep)
        .join('/');
      const reportedPath = relativePath.startsWith('..')
        ? filePath.split(path.sep).join('/')
        : relativePath;
      const file = readSourceFile(reportedPath, readFileSync(filePath, 'utf8'));
      findings.push(...lintFile(file));
      annotations.push(...listAnnotations(file));
    }
  }
  return { findings, annotations };
}

function repoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
}

function parseArgs(argv) {
  const options = { paths: [], json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--path') {
      const value = argv[index + 1];
      if (!value) throw new Error('--path requires a file or directory');
      options.paths.push(value);
      index += 1;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (options.paths.length === 0) {
    options.paths.push(path.join(repoRoot(), 'ts/examples'));
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const root = repoRoot();
  const { findings, annotations } = lintPaths(options.paths, {
    displayRoot: root,
  });

  if (options.json) {
    console.log(
      JSON.stringify({ rules: RULE_IDS, findings, annotations }, null, 2),
    );
  } else if (findings.length === 0) {
    console.log(
      `examples-lint: PASS (${RULE_IDS.length} invariants, ${options.paths
        .map((entry) => path.relative(root, entry) || entry)
        .join(', ')})`,
    );
  } else {
    for (const entry of findings) {
      console.error(
        `${entry.path}:${entry.line}: ${entry.ruleId}: ${entry.lineText}`,
      );
    }
    console.error(
      `examples-lint: FAIL (${findings.length} finding(s)); annotate a real exception with "examples-lint-allow: <rule> - <reason>"`,
    );
  }

  process.exitCode = findings.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined) {
  const invokedPath = path.resolve(process.argv[1]);
  if (invokedPath === fileURLToPath(import.meta.url)) main();
}
