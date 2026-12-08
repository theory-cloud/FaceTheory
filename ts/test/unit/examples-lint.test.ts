// examples-lint self-test.
//
// The four shared example invariants are only a gate if each one catches its
// negative fixture, passes its positive fixture, and leaves the live example
// tree clean. Every case below drives the real CLI, so the self-test fails if the
// rules, the annotation parser, or the exit codes drift apart.

import assert from 'node:assert/strict';
import test from 'node:test';

import { execFile } from 'node:child_process';
import path from 'node:path';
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
