# SEC-1 supply-chain remediation, rework round 1 (2026-12-07)

Scope: rework round 1 of assignment `asgn_20261206_ft_m3` (Linear THE-3761) on branch
`facetheory/security-remediation-m3-20261207`, whose rework round 0 head is
`0734cd482f849a8e12ba8c5a8f2dd5c1764825e8` (PR #666, target `staging`).

Bounded question: reproduce the SEC-1 / `scripts/verify-npm-audit.sh` failure at that head, then remove
every vulnerable dependency version that a compatible declaration/lockfile update can remove, without
touching the allowlist, an exception policy, the audit level, a CI workflow, a governance or evidence
verifier, release state, or product semantics.

## Result in one line

Non-bundled findings are fixed; the gate stays red on exactly one advisory that ships **inside** the
AWS-published `aws-cdk-lib` tarball and cannot be upgraded from this repository. An operator ruling is
required to close it (see "Operator decision" below). No green claim is made.

## Failing first, at the rework round 0 head

`node_modules` matched the committed lock, the worktree was clean, and `ts/package-lock.json`,
`infra/apptheory-ssr-site/package-lock.json` and `infra/apptheory-ssg-isr-site/package-lock.json` were
byte-identical to `origin/staging` `8f85e77`.

```
$ git rev-parse HEAD
0734cd482f849a8e12ba8c5a8f2dd5c1764825e8

$ bash scripts/verify-npm-audit.sh
npm-audit: FAIL (ts)
  @eslint/config-array: severity=low nodes=node_modules/@eslint/config-array
  @theory-cloud/apptheory-cdk: severity=low nodes=node_modules/@theory-cloud/apptheory-cdk
  @typescript-eslint/eslint-plugin: severity=low nodes=node_modules/@typescript-eslint/eslint-plugin
  @typescript-eslint/parser: severity=low nodes=node_modules/@typescript-eslint/parser
  @typescript-eslint/type-utils: severity=low nodes=node_modules/@typescript-eslint/type-utils
  @typescript-eslint/typescript-estree: severity=low nodes=node_modules/@typescript-eslint/typescript-estree
  @typescript-eslint/utils: severity=low nodes=node_modules/@typescript-eslint/utils
  aws-cdk-lib: severity=low nodes=node_modules/aws-cdk-lib
  c8: severity=low nodes=node_modules/c8
  cross-spawn: severity=critical nodes=node_modules/cross-spawn
  eslint: severity=low nodes=node_modules/eslint
  glob: severity=moderate nodes=node_modules/glob
  minimatch: severity=low nodes=node_modules/aws-cdk-lib/node_modules/minimatch,node_modules/minimatch
  test-exclude: severity=moderate nodes=node_modules/test-exclude
exit 1
```

`sec1-before-ts-audit.json` is the machine report behind those lines
(`npm audit --package-lock-only --json` in `ts/`, exit 1, metadata
`{low: 11, moderate: 2, critical: 1, total: 14}`). The same 14-name list is the block already committed in
`gov-infra/evidence/SEC-1-output.log` and in the round-0 rubric record, which is why the hosted `rubric`
check failed at that head (recorded verdict FAIL, `rubric exit=2`).

Both infra projects fail the same way on the same bundled node.

## Passing after, per dependency path

`sec1-after-ts-audit.json` is the same command on the repaired tree (exit 1, metadata
`{low: 3, total: 3}`, names `@theory-cloud/apptheory-cdk`, `aws-cdk-lib`, `minimatch`).

| Advisory (severity) | Vulnerable range | Was | Now | Remedy |
| --- | --- | --- | --- | --- |
| `GHSA-ghv9-86vm-4v8m` (critical), `GHSA-m6qr-m48x-3xhh` (high), `GHSA-w3gc-668g-rf8f` (high) `cross-spawn` | `< 7.1.1` | `7.0.6` | `7.1.2` | lockfile refresh inside the existing `^7.0.6` ranges (`eslint`, `foreground-child`) |
| `GHSA-qxr8-q827-836c`, `GHSA-c6wh-w8c3-cv3g` (medium) `glob` | `<= 14.0.5` | `14.0.3` | `14.0.8` | `ts/package.json` `overrides.glob` patch bump (+ lockfile) |
| `GHSA-3924-r96c-gp9w` (low) `minimatch`, non-bundled nodes | `11.0.6 - 11.0.9` | `11.0.9` | `11.0.10` | `ts/package.json` `overrides.minimatch` patch bump (+ lockfile) |
| `test-exclude`, `c8` (moderate/low, `via` `glob`/`minimatch`) | — | reported | cleared | clear automatically once their only vulnerable dependencies clear |
| `eslint`, `@eslint/config-array`, `@typescript-eslint/*` (low, `via` `minimatch`) | — | reported | cleared | as above, plus `@typescript-eslint/*` `8.73.0` -> `8.74.0` inside the existing `^8.72.0`/`^8.73.0` ranges |
| `GHSA-3924-r96c-gp9w` (low) `minimatch`, node `node_modules/aws-cdk-lib/node_modules/minimatch` | `11.0.6 - 11.0.9` | `11.0.9` | **`11.0.9` (unchanged)** | **not actionable in this repository — see below** |

All six remaining-to-clear paths were cleared by three declaration edits and lockfile re-resolution; no
allowlist line, audit threshold, workflow, verifier or product code was touched. `npm ci` reproduces the
repaired tree from the committed lock, and `ts/` `node_modules` matches it
(`cross-spawn 7.1.2`, `minimatch 11.0.10`, `glob 14.0.8`, `@typescript-eslint/* 8.74.0`).

## The residual finding

`aws-cdk-lib` `2.278.0` declares `minimatch` in `bundleDependencies` and ships
`node_modules/aws-cdk-lib/node_modules/minimatch` `11.0.9` inside its own published tarball (the lock
records the node with `"inBundle": true`). npm resolves `overrides` for packaged dependencies but not for
bundled content: a probe with `overrides.minimatch = 11.0.10` against `aws-cdk-lib@2.278.0` still
produces the `inBundle` node at `11.0.9`, and a real `npm ci` installs `11.0.9` from that tarball.
`2.278.0` is also the newest published `aws-cdk-lib` and the exact peer `@theory-cloud/apptheory-cdk`
`v7.7.0` declares, so neither an in-repo override nor a compatible bump reaches the vulnerable copy.
The `aws-cdk-lib` and `@theory-cloud/apptheory-cdk` entries are npm's transitive restatement of this one
node, not separate advisories.

Therefore `scripts/verify-npm-audit.sh` still exits 1 on all three audited projects, `make rubric` still
exits 2 at SEC-1, and the truthful verdict for this gate remains FAIL.

## Operator decision required

Exactly one of these, and none of them is available to this assignment:

1. **Grant a scoped, self-expiring allowlist exception** in
   `gov-infra/planning/facetheory-supply-chain-allowlist.txt` for `GHSA-3924-r96c-gp9w`,
   `package=minimatch`, `version=11.0.9`, nodes `node_modules/aws-cdk-lib/node_modules/minimatch`,
   projects `ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site`, with an expiry — the same shape
   the 2026-10-03 ruling ("if a vulnerable dependency is bundled in AWS we make an exception until its
   updated there") produced for the bundled `minimatch` `10.2.6` and bundled `brace-expansion` entries.
2. **Wait for an `aws-cdk-lib` release that bundles `minimatch >= 11.0.10`** and move the pin, which is
   also an AppTheory `@theory-cloud/apptheory-cdk` peer decision (cross-repo).
3. **Accept SEC-1 red** and keep the rubric record as a truthful FAIL.

The first option is the only one that makes the hosted `rubric` check green without an upstream release,
and it is explicitly out of scope here: this assignment may not change an allowlist or an exception
policy.

## Non-claims

This artifact records local, source-only evidence. It claims nothing about a published release, a
deployed Lambda Function URL, edge behaviour beyond the request the audited packages describe, or the
dependency graph of any package version this repository does not pin.
