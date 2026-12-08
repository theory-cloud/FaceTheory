// examples-lint self-test.
//
// The four shared example invariants are only a gate if each one catches its
// negative fixture, passes its positive fixture, and leaves the live example
// tree clean. Every case below drives the real CLI, so the self-test fails if the
// rules, the annotation parser, or the exit codes drift apart.

import assert from 'node:assert/strict';
import test from 'node:test';

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve('..');
const LINT = path.join(REPO_ROOT, 'scripts/examples-lint/lint.mjs');
const FIXTURES = path.join(REPO_ROOT, 'scripts/examples-lint/fixtures');

async function runLint(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [LINT, ...args],
      { cwd: REPO_ROOT },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: failed.code ?? 1,
      stdout: failed.stdout ?? '',
      stderr: failed.stderr ?? '',
    };
  }
}

test('examples-lint: the live example tree satisfies every invariant', async () => {
  const result = await runLint([]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /examples-lint: PASS \(5 invariants/);
});

const CASES = [
  {
    rule: 'no-unauthenticated-mutation',
    fixture: 'violation.ts',
  },
  {
    rule: 'no-public-test-seam',
    fixture: 'violation.ts',
  },
  {
    rule: 'no-middleware-skipping-route',
    fixture: 'violation.ts',
  },
  {
    rule: 'no-hardcoded-authorized-guard',
    fixture: 'violation.ts',
  },
  {
    rule: 'no-wildcard-bind',
    fixture: 'violation.ts',
  },
];

for (const entry of CASES) {
  test(`examples-lint: ${entry.rule} refuses its negative fixture`, async () => {
    const result = await runLint([
      '--path',
      path.join(FIXTURES, entry.rule, entry.fixture),
    ]);

    assert.equal(result.code, 1, result.stdout);
    assert.match(result.stderr, new RegExp(entry.rule));
    assert.match(result.stderr, /examples-lint: FAIL/);
  });

  test(`examples-lint: ${entry.rule} accepts its positive fixture`, async () => {
    const result = await runLint([
      '--path',
      path.join(FIXTURES, entry.rule, 'clean.ts'),
    ]);

    assert.equal(result.code, 0, result.stderr);
  });
}

test('examples-lint: a reasoned file annotation is the only exemption', async () => {
  const annotated = await runLint([
    '--path',
    path.join(FIXTURES, 'no-hardcoded-authorized-guard/annotated.ts'),
  ]);
  assert.equal(annotated.code, 0, annotated.stderr);

  const bare = await runLint([
    '--path',
    path.join(FIXTURES, 'no-hardcoded-authorized-guard/bare-annotation.ts'),
  ]);
  assert.equal(bare.code, 1, bare.stdout);
  assert.match(bare.stderr, /no-hardcoded-authorized-guard/);
});

test('examples-lint: a line annotation is honoured only as its own line comment', async () => {
  const annotated = await runLint([
    '--path',
    path.join(FIXTURES, 'no-hardcoded-authorized-guard/line-annotated.ts'),
  ]);
  assert.equal(annotated.code, 0, annotated.stderr);
});

// The negative controls for the annotation grammar. Each of these silenced the
// rule before the marker was bound to an own-line comment in code, so each one is
// the failing-first record for the suppression defect: a marker that is not a
// reviewable annotation must never exempt anything.
const NON_COMMENT_MARKERS = [
  'string-marker.ts',
  'block-marker.ts',
  'trailing-marker.ts',
  'template-marker.ts',
  'block-comment-marker.ts',
  'template-line-marker.ts',
  'jsx-text-marker.tsx',
  'svelte-markup-marker.svelte',
  'svelte-markup-comment-marker.svelte',
];

for (const fixture of NON_COMMENT_MARKERS) {
  test(`examples-lint: ${fixture} does not silence the rule`, async () => {
    const result = await runLint([
      '--path',
      path.join(FIXTURES, 'no-hardcoded-authorized-guard', fixture),
    ]);

    assert.equal(result.code, 1, result.stdout);
    assert.match(result.stderr, /no-hardcoded-authorized-guard/);
  });
}

// The positive controls for the same grammar. A state-aware parse must return to
// code after a template literal, an interpolation, or a JSX element, or it would
// refuse the real annotations a file is entitled to declare.
const REAL_ANNOTATIONS = [
  'annotated.ts',
  'marker-after-template.ts',
  'template-interpolation.ts',
  'svelte-markup-comment-apostrophe.svelte',
  'svelte-abrupt-comment-close.svelte',
];

for (const fixture of REAL_ANNOTATIONS) {
  test(`examples-lint: ${fixture} keeps its real own-line annotation`, async () => {
    const result = await runLint([
      '--json',
      '--path',
      path.join(FIXTURES, 'no-hardcoded-authorized-guard', fixture),
    ]);

    assert.equal(result.code, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as {
      findings: unknown[];
      annotations: Array<{ path: string; scope: string; ruleId: string }>;
    };
    assert.deepEqual(parsed.findings, []);
    assert.deepEqual(
      parsed.annotations.map((entry) => ({
        file: path.basename(entry.path),
        scope: entry.scope,
        ruleId: entry.ruleId,
      })),
      [
        {
          file: fixture,
          scope: 'file',
          ruleId: 'no-hardcoded-authorized-guard',
        },
      ],
    );
  });
}

test('examples-lint: a template literal creates no annotation to enumerate', async () => {
  const result = await runLint([
    '--json',
    '--path',
    path.join(FIXTURES, 'no-hardcoded-authorized-guard', 'template-marker.ts'),
  ]);

  assert.equal(result.code, 1);
  const parsed = JSON.parse(result.stdout) as {
    findings: Array<{ ruleId: string }>;
    annotations: unknown[];
  };
  assert.deepEqual(parsed.annotations, []);
  assert.deepEqual(
    parsed.findings.map((entry) => entry.ruleId),
    ['no-hardcoded-authorized-guard'],
  );
});

test('examples-lint: --json enumerates every honoured exemption', async () => {
  const result = await runLint([
    '--json',
    '--path',
    path.join(FIXTURES, 'no-hardcoded-authorized-guard/annotated.ts'),
    '--path',
    path.join(FIXTURES, 'no-hardcoded-authorized-guard/line-annotated.ts'),
  ]);

  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout) as {
    annotations: Array<{
      path: string;
      line: number;
      scope: string;
      ruleId: string;
      reason: string;
    }>;
  };
  assert.deepEqual(
    parsed.annotations.map((entry) => ({
      file: path.basename(entry.path),
      scope: entry.scope,
      ruleId: entry.ruleId,
    })),
    [
      {
        file: 'annotated.ts',
        scope: 'file',
        ruleId: 'no-hardcoded-authorized-guard',
      },
      {
        file: 'line-annotated.ts',
        scope: 'line',
        ruleId: 'no-hardcoded-authorized-guard',
      },
    ],
  );
  for (const entry of parsed.annotations) {
    assert.ok(entry.reason.length >= 12, 'an exemption carries a reason');
  }
});

test('examples-lint: the live example tree declares exactly one audited exemption', async () => {
  const result = await runLint(['--json']);

  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout) as {
    annotations: Array<{ path: string; scope: string; ruleId: string }>;
  };
  assert.deepEqual(
    parsed.annotations.map((entry) => ({
      path: entry.path,
      scope: entry.scope,
      ruleId: entry.ruleId,
    })),
    [
      {
        path: 'ts/examples/control-plane-host-owned-contracts/handler.ts',
        scope: 'file',
        ruleId: 'no-hardcoded-authorized-guard',
      },
    ],
  );
});

test('examples-lint: --json reports the rule ids and findings', async () => {
  const result = await runLint([
    '--json',
    '--path',
    path.join(FIXTURES, 'no-public-test-seam/violation.ts'),
  ]);

  assert.equal(result.code, 1);
  const parsed = JSON.parse(result.stdout) as {
    rules: string[];
    findings: Array<{ ruleId: string; path: string; line: number }>;
  };
  assert.deepEqual(parsed.rules, [
    'no-unauthenticated-mutation',
    'no-public-test-seam',
    'no-middleware-skipping-route',
    'no-hardcoded-authorized-guard',
    'no-wildcard-bind',
  ]);
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0]?.ruleId, 'no-public-test-seam');
});

// Escaped-newline continuations.
//
// `scanLineStates` returns one start state per physical line, and `readSourceFile`
// indexes that array against `content.split('\n')`. A backslash that ends a line
// inside a string, a template literal, a regular expression, or a quoted
// JSX/Svelte attribute swallows the newline: the construct continues, and the next
// physical line begins still inside it. When the scan stepped over such a newline
// without recording a line state the array came out one entry short, so every
// later line's state slid onto its predecessor's and a line of literal text was
// read as code — honouring a marker that is really string or template content and
// suppressing a real violation. Each negative fixture below was green-but-wrong
// that way, and each must now be refused.
const ESCAPED_NEWLINE_NEGATIVES = [
  'escaped-newline-string-file-marker.ts',
  'escaped-newline-string-line-marker.ts',
  'escaped-newline-template-file-marker.ts',
  'escaped-newline-template-line-marker.ts',
  'escaped-newline-interpolation-marker.ts',
  'escaped-newline-jsx-attribute-marker.tsx',
  'escaped-newline-svelte-script-marker.svelte',
];

for (const fixture of ESCAPED_NEWLINE_NEGATIVES) {
  test(`examples-lint: ${fixture} does not silence the rule`, async () => {
    const result = await runLint([
      '--json',
      '--path',
      path.join(FIXTURES, 'no-hardcoded-authorized-guard', fixture),
    ]);

    assert.equal(result.code, 1, result.stdout);
    const parsed = JSON.parse(result.stdout) as {
      findings: Array<{ line: number; ruleId: string }>;
      annotations: unknown[];
    };
    assert.deepEqual(
      parsed.annotations,
      [],
      'a continuation-swallowed marker is content, not an exemption',
    );
    assert.deepEqual(
      parsed.findings.map((entry) => entry.ruleId),
      ['no-hardcoded-authorized-guard'],
    );
  });
}

// The positive controls for the same correction. A continuation must not cost a
// file the exemptions it really declares: the real own-line comment that follows
// one still has to be found in code, or the correction would simply refuse every
// annotation in any file that mentions a line continuation.
const ESCAPED_NEWLINE_REAL_ANNOTATIONS = [
  { fixture: 'marker-after-escaped-newline-string.ts', scope: 'file' },
  { fixture: 'marker-after-escaped-newline-template.ts', scope: 'file' },
  { fixture: 'line-annotated-after-escaped-newline.ts', scope: 'line' },
];

for (const { fixture, scope } of ESCAPED_NEWLINE_REAL_ANNOTATIONS) {
  test(`examples-lint: ${fixture} keeps its real own-line annotation`, async () => {
    const result = await runLint([
      '--json',
      '--path',
      path.join(FIXTURES, 'no-hardcoded-authorized-guard', fixture),
    ]);

    assert.equal(result.code, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as {
      findings: unknown[];
      annotations: Array<{ path: string; scope: string; ruleId: string }>;
    };
    assert.deepEqual(parsed.findings, []);
    assert.deepEqual(
      parsed.annotations.map((entry) => ({
        file: path.basename(entry.path),
        scope: entry.scope,
        ruleId: entry.ruleId,
      })),
      [{ file: fixture, scope, ruleId: 'no-hardcoded-authorized-guard' }],
    );
  });
}

// The structural invariant behind all of the above, asserted at the parser rather
// than through a fixture's outcome: one start state for every physical line, for
// every source shape this repository ships as a fixture. A future construct that
// consumes a newline without recording it fails here first, before it can quietly
// widen who may suppress an invariant.
type LineState =
  'code' | 'comment' | 'string' | 'template' | 'regex' | 'markup';

type LintParserModule = {
  LINE_STATE: Record<LineState, LineState>;
  readSourceFile(
    relativePath: string,
    content: string,
  ): {
    annotations: Map<number, { ruleId: string; reason: string }>;
    fileAnnotations: Map<string, string>;
  };
  scanLineStates(relativePath: string, content: string): LineState[];
};

async function loadLintParser(): Promise<LintParserModule> {
  return (await import(pathToFileURL(LINT).href)) as LintParserModule;
}

async function listFixtureFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listFixtureFiles(target)));
    else files.push(target);
  }
  return files.sort();
}

test('examples-lint: every fixture line has exactly one start state', async () => {
  const { scanLineStates } = await loadLintParser();
  const fixtures = await listFixtureFiles(FIXTURES);

  assert.ok(fixtures.length > 0, 'the fixture tree is not empty');
  for (const fixture of fixtures) {
    const content = await readFile(fixture, 'utf8');
    const states = scanLineStates(path.relative(REPO_ROOT, fixture), content);
    assert.equal(
      states.length,
      content.split('\n').length,
      `${path.basename(fixture)} must yield one start state per physical line`,
    );
  }
});

test('examples-lint: an escaped newline is recorded in every construct that can swallow one', async () => {
  const { LINE_STATE, scanLineStates } = await loadLintParser();
  const marker =
    '// examples-lint-allow-file: no-wildcard-bind - a continuation is not an exemption';
  const cases: Array<{
    name: string;
    path: string;
    lines: string[];
    expected: string;
  }> = [
    {
      name: 'double-quoted string',
      path: 'sample.ts',
      lines: ['const a = "text \\', marker, 'server.listen(port);', ''],
      expected: LINE_STATE.string,
    },
    {
      name: 'single-quoted string',
      path: 'sample.ts',
      lines: ["const a = 'text \\", marker, 'server.listen(port);', ''],
      expected: LINE_STATE.string,
    },
    {
      name: 'template literal',
      path: 'sample.ts',
      lines: ['const a = `text \\', marker, 'server.listen(port);', ''],
      expected: LINE_STATE.template,
    },
    {
      name: 'string inside a template interpolation',
      path: 'sample.ts',
      lines: [
        'const a = `x ${"text \\',
        marker,
        '"} y`;',
        'server.listen(port);',
        '',
      ],
      expected: LINE_STATE.string,
    },
    {
      name: 'quoted JSX attribute',
      path: 'sample.tsx',
      lines: [
        'const A = () => (',
        '  <b title="text \\',
        marker,
        '" />',
        ');',
        'server.listen(port);',
        '',
      ],
      expected: LINE_STATE.markup,
    },
    {
      name: 'template inside a Svelte script',
      path: 'sample.svelte',
      lines: [
        '<script lang="ts">',
        'const a = `text \\',
        marker,
        '`;',
        '</script>',
        '',
      ],
      expected: LINE_STATE.template,
    },
  ];

  for (const scenario of cases) {
    for (const newline of ['\n', '\r\n']) {
      const content = scenario.lines.join(newline);
      const states = scanLineStates(scenario.path, content);
      assert.equal(
        states.length,
        content.split('\n').length,
        `${scenario.name} (${JSON.stringify(newline)}) keeps one state per line`,
      );
      // The continued line is still inside the construct, so it is never code.
      const continued = content
        .split(newline)
        .findIndex((line) => line.startsWith('//'));
      assert.notEqual(
        states[continued],
        LINE_STATE.code,
        `${scenario.name} (${JSON.stringify(newline)}) does not read the continued line as code`,
      );
      assert.equal(states[continued], scenario.expected, scenario.name);
    }
  }
});

test('examples-lint: a genuinely unterminated construct still yields one state per line', async () => {
  const { scanLineStates } = await loadLintParser();
  const unterminated = [
    'const a = `open template\n',
    'still inside\n',
    'to the end\n',
  ].join('');
  const states = scanLineStates('sample.ts', unterminated);
  assert.equal(states.length, unterminated.split('\n').length);
  assert.deepEqual(
    states.slice(1),
    ['template', 'template', 'template'],
    'an unterminated construct stays open and fails closed',
  );

  for (const content of [
    'const a = "open string\nsecond line\n',
    'const a = /* open comment\nsecond line\n',
    'const a = /open regex\nsecond line\n',
  ]) {
    assert.equal(
      scanLineStates('sample.ts', content).length,
      content.split('\n').length,
      'an unterminated construct never loses a line state',
    );
  }
});

// Markup comment frames.
//
// `repro_FT-R2R2-08`: Svelte/JSX markup had no lexical comment frame, so `<!--`
// opened an element and the first apostrophe or quote in the comment text opened
// an attribute quote that never closed. Everything after it — including a whole
// `<script>` — was then classified `markup`, which is fail-closed (no exemption
// could be honoured there) but silently refused every real annotation in the
// script. `markupRegionAt` now frames an HTML comment, a CDATA section, and a
// bogus comment the way a browser tokenizes them, and closes each the way a
// browser closes it.
test('repro_FT-R2R2-08: a markup comment frame keeps a script annotation readable', async () => {
  const { LINE_STATE, scanLineStates } = await loadLintParser();

  // The failing-first shape: one apostrophe in the comment text, a real
  // own-line annotation in the script below it.
  const content = [
    "<!-- Fixture: the comment's apostrophe must not swallow the script -->",
    '<template>',
    '  <h1>Demo</h1>',
    '</template>',
    '<script lang="ts">',
    '  // examples-lint-allow-file: no-hardcoded-authorized-guard - a frame, not a tag',
    '  export const gate = () => ({ ok: true });',
    '</script>',
    '',
  ].join('\n');

  const states = scanLineStates('sample.svelte', content);
  assert.equal(states.length, content.split('\n').length);
  // One entry per line, holding the state the line begins in: the top-level
  // frame is markup, the comment opens and closes inside line 0, the script
  // below it is code, and the file returns to markup after `</script>`.
  assert.deepEqual(states, [
    'markup',
    'markup',
    'markup',
    'markup',
    'markup',
    'code',
    'code',
    'code',
    'markup',
  ]);

  // The same content through the CLI: the annotation is honoured, so the fixture
  // is exempt and nothing is reported.
  const result = await runLint([
    '--json',
    '--path',
    path.join(FIXTURES, 'no-hardcoded-authorized-guard/svelte-markup-comment-apostrophe.svelte'),
  ]);
  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout) as {
    findings: unknown[];
    annotations: Array<{ scope: string; ruleId: string }>;
  };
  assert.deepEqual(parsed.findings, []);
  assert.deepEqual(
    parsed.annotations.map((entry) => ({ scope: entry.scope, ruleId: entry.ruleId })),
    [{ scope: 'file', ruleId: 'no-hardcoded-authorized-guard' }],
  );
});

test('repro_FT-R2R2-08: a comment frame closes where a browser closes it', async () => {
  const { LINE_STATE, readSourceFile, scanLineStates } = await loadLintParser();

  // An abruptly closed comment (`<!-->`) ends at once, so the code below it is
  // still code. A frame that waited for a later `-->` would swallow the file.
  for (const abrupt of ['<!-->', '<!--->']) {
    const content = [abrupt, '<script>', '  const ok = 1;', '</script>', ''].join('\n');
    const states = scanLineStates('sample.svelte', content);
    assert.equal(states.length, content.split('\n').length);
    assert.equal(states[1], LINE_STATE.markup, `${abrupt} closes on its own line`);
    assert.equal(states[2], LINE_STATE.code, `${abrupt} lets the script be code`);
  }

  // `--!>` closes a comment too, and CDATA closes at `]]>`.
  const bangClose = ['<!--', 'text', '--!>', '<script>', '  const ok = 1;', '</script>', ''].join('\n');
  const bangStates = scanLineStates('sample.svelte', bangClose);
  assert.equal(bangStates.length, bangClose.split('\n').length);
  assert.deepEqual(bangStates.slice(0, 3), ['markup', 'comment', 'comment']);
  assert.equal(bangStates[4], LINE_STATE.code);

  const cdata = ['<![CDATA[', "  the script's states", ']]>', '<script>', '  const ok = 1;', '</script>', ''].join('\n');
  const cdataStates = scanLineStates('sample.svelte', cdata);
  assert.equal(cdataStates.length, cdata.split('\n').length);
  assert.deepEqual(cdataStates.slice(0, 3), ['markup', 'comment', 'comment']);
  assert.equal(cdataStates[4], LINE_STATE.code);

  // An unterminated comment runs to the end of the file, exactly as a browser
  // does, and stays fail-closed.
  const unterminated = ['<!--', 'still inside', 'to the end', ''].join('\n');
  assert.deepEqual(scanLineStates('sample.svelte', unterminated), [
    'markup',
    'comment',
    'comment',
    'comment',
  ]);

  // A marker written as comment text is still not an annotation.
  const textMarker = [
    '<template>',
    '  <!-- examples-lint-allow-file: no-hardcoded-authorized-guard - comment text -->',
    '</template>',
    '<script>',
    '  export const gate = () => ({ ok: true });',
    '</script>',
    '',
  ].join('\n');
  const textStates = scanLineStates('sample.svelte', textMarker);
  assert.notEqual(
    textStates[1],
    LINE_STATE.code,
    'a marker written as comment text is never code',
  );
  const textFile = readSourceFile('sample.svelte', textMarker);
  assert.deepEqual(
    [...textFile.annotations.values()],
    [],
    'comment text creates no annotation to enumerate',
  );
});

// CRLF annotations.
//
// `repro_FT-R2R2-09`: `readSourceFile` indexes the state scan against
// `content.split('\n')`, and a CRLF file leaves `\r` on every line. A JavaScript
// `.` does not match `\r`, so `(\S.*)$` stopped matching and every annotation in
// a CRLF file was lost. The line split is unchanged (one state per physical line,
// as before); only the trailing carriage return is stripped from the line text.
test('repro_FT-R2R2-09: an annotation is honoured under LF and under CRLF', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'examples-lint-crlf-'));
  try {
    const body = [
      'export const gate = () => ({',
      '  // examples-lint-allow: no-hardcoded-authorized-guard - CRLF must not lose the exemption',
      "  ok: true,",
      "  plane: 'staff',",
      '});',
      '',
    ].join('\n');

    for (const [label, newline] of [
      ['LF', '\n'],
      ['CRLF', '\r\n'],
    ] as const) {
      const file = path.join(directory, `annotated-${label}.ts`);
      const content = body.replace(/\n/g, newline);
      await writeFile(file, content, 'utf8');
      assert.ok(content.includes('\r\n') === (newline === '\r\n'));

      const result = await runLint(['--json', '--path', file]);
      assert.equal(result.code, 0, `${label}: ${result.stderr}`);
      const parsed = JSON.parse(result.stdout) as {
        findings: unknown[];
        annotations: Array<{ scope: string; ruleId: string }>;
      };
      assert.deepEqual(parsed.findings, [], `${label} reports nothing`);
      assert.deepEqual(
        parsed.annotations.map((entry) => ({ scope: entry.scope, ruleId: entry.ruleId })),
        [{ scope: 'line', ruleId: 'no-hardcoded-authorized-guard' }],
        `${label} honours the annotation`,
      );
    }

    // The negative control: CRLF handling must not turn literal text into an
    // annotation.
    for (const [label, newline] of [
      ['LF', '\n'],
      ['CRLF', '\r\n'],
    ] as const) {
      const file = path.join(directory, `literal-${label}.ts`);
      const content = [
        'export const banner = `',
        '  // examples-lint-allow-file: no-hardcoded-authorized-guard - literal text, not a comment',
        '`;',
        'export const gate = () => ({ ok: true });',
        '',
      ]
        .join('\n')
        .replace(/\n/g, newline);
      await writeFile(file, content, 'utf8');

      const result = await runLint(['--json', '--path', file]);
      assert.equal(result.code, 1, `${label}: a literal marker must not exempt`);
      const parsed = JSON.parse(result.stdout) as {
        findings: Array<{ ruleId: string }>;
        annotations: unknown[];
      };
      assert.deepEqual(parsed.annotations, [], `${label} creates no annotation`);
      assert.deepEqual(
        parsed.findings.map((entry) => entry.ruleId),
        ['no-hardcoded-authorized-guard'],
      );
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
  }
});
