# Upstream Release Pins (AppTheory + TableTheory)

FaceTheory depends on upstream repos that intentionally do **not** publish to the npm registry.
GitHub Releases (release assets) are the source of truth.

This file records the currently pinned versions and the exact install strings we expect FaceTheory apps/examples to use.

## Pins

- AppTheory (TypeScript): `v7.12.1`
- AppTheory (CDK): `v7.12.1`
- TableTheory (TypeScript): `v7.2.4`
- Go toolchain (`.go-version`): `1.27.5` — the `toolchain` line the pinned AppTheory release declares in its `go.mod`

Both AppTheory pins are the same tag again. `v7.12.1` is the release whose CDK package still declares
`peerDependencies.aws-cdk-lib` **exactly** `2.279.0` and whose runtime package still declares the TableTheory `v7.2.4`
tarball with the same `sha512-o3R4gnns…` integrity, so the runtime, the CDK package, TableTheory and the `aws-cdk-lib`
beneath them agree and no pin has to lag another. This is a carry-through inside the `7.12` line, so TableTheory stays
at `v7.2.4` rather than moving with it. The Go floor follows the runtime release, and `v7.12.1` still asks for
`go 1.27` with `toolchain go1.27.5`, so `.go-version` does not move. The local harness runner pin in
`scripts/local/examples-local.json` names the same tag.

These are resolved at use time, not remembered: read `gh api repos/theory-cloud/<repo>/releases/latest`,
require `"immutable": true`, pin the exact tag, take the asset names from that tag, and verify each
asset against the release's own `SHA256SUMS.txt` (AppTheory) or `tabletheory-SHA256SUMS.txt`
(TableTheory) before recording the integrity.

## 7.12.1 (runtime + CDK) / 7.2.4 Compatibility Impact

AppTheory `v7.12.0` -> `v7.12.1` for the runtime and the CDK package. TableTheory stays at `v7.2.4`: the `v7.12.1`
runtime declares that same tarball with the same `sha512-o3R4gnns…` integrity `v7.12.0` declared, so there is no
second TableTheory pin to move and no lockfile picks up an older TableTheory URL. It is a pin move, not a shape
change — no source, example, template or snapshot moves, `aws-cdk-lib` stays at `2.279.0` because `v7.12.1`'s CDK
package still declares that exact peer, and `.go-version` stays at `1.27.5`.

- AppTheory `v7.12.1`: published `2026-12-23T21:03:41Z` from `main` `a65c511bd1c0b8ae4a3e40c8f42a0b8120bc79e3` (the
  release-please release-PR merge commit; `object.type = commit`, so the tag names the commit directly, and
  `refs/tags/cdk-go/apptheorycdk/v7.12.1` names the same commit). `immutable: true`, not a draft, not a prerelease, and
  `releases/latest` for the repository. Both `package.json` files report `7.12.1`.

Both tarballs were downloaded from the release and hashed before a pin moved: the runtime tarball is 604213 bytes,
SHA-256 `68c0fda3d4f59529fd66e27f0c86bbb7bf6a231ede5bf088e1859ad1d8b8c089`; the CDK tarball 1097482 bytes, SHA-256
`1dbfbd23ea11f159f949ba9ee656182703a5c5391ee9876e0813dafbb3d5755e`. Both match the release's own `SHA256SUMS.txt`
(592 bytes, SHA-256 `fee6e8a2043d68d35ad86063a751efffccc4371ba74bb37868d52171b650d400`), and every lockfile records the
matching SHA-512 integrity (§Release Asset SHA-256).

### The runtime diff is one emitted module with its two maps, and the manifest

The `v7.12.1` runtime tarball carries the same 315-file inventory as `v7.12.0`; four files differ, none is added and
none is removed — `dist/mcpfacade.js`, `dist/mcpfacade.js.map`, `dist/mcpfacade.d.ts.map` and `package.json`. The
`mcpfacade` change is documentation carried in the emitted module: the dynamic-client-registration redirect rule now
states what it does — an accepted redirect entry is returned byte-identical and whitespace anywhere is refused rather
than accepted in a trimmed form — and the classic RFC 7591 validator on the `oauth` surface
(`validateDynamicClientRegistrationRequest`, which trims each value and matches a policy allowlist) is named as the
different rule it is. No exported symbol, declared type or runtime branch moves, so the declaration surface
FaceTheory's host-side MCP facade compiles against is the one it compiled against before. The manifest changes only
its own version.

### The CDK diff is one behavioural module and the JSII version literal

`@theory-cloud/apptheory-cdk` `v7.12.1` publishes the same 236 files as `v7.12.0`: 57 differ and none is added or
removed. `lib/protected-public-api.{ts,d.ts,js}` is the behavioural one — a caller-supplied `props.edgeWebAclArn` is
now trimmed of surrounding whitespace before it is emitted into `WebACLId`, and `edgeWebAclArn` reports the trimmed
value. The other 54 are `.jsii` and 52 `lib/*.js` carrying nothing but the JSII runtime-type version literal
(`"7.12.0"` -> `"7.12.1"`), plus `package.json`. `peerDependencies.aws-cdk-lib` is still **exactly** `2.279.0` and
`constructs` `^10.8.1`, so neither moves and the nested `@theory-cloud/apptheory-cdk` override stays at `2.279.0`.
Neither reference stack consumes `ProtectedPublicApi` (`git grep` matches nothing under `infra/`, `ts/src` or
`ts/test`), so nothing in the two stacks needed adapting: both were re-tested on this tree and `npm test` passes 31 and
33 assertions with all four committed templates byte-identical — `ssr-site-stack` 47771 bytes, `ssr-site-stack.legacy`
49742, `ssg-isr-site-stack` 60954, `ssg-isr-site-stack.legacy` 62733 — and no snapshot file changed.

### The AWS SDK closure and the three lockfiles do not move

The `@aws-sdk/*` floor does not move here: the `v7.12.1` runtime still declares `^3.1194.0` on all seven `@aws-sdk/*`
dependencies, exactly as `v7.12.0` did, so nothing under that closure re-resolves and no recorded node is added or
removed in any lockfile. All three lockfiles were regenerated on this tree with a real `npm install --ignore-scripts` —
each diff is exactly the eight pin lines (the `dependencies`/`devDependencies` spec plus the recorded `version`,
`resolved` and `integrity` on both `@theory-cloud/apptheory*` nodes, 8 insertions and 8 deletions per file) — and each
was validated with a real `npm ci --ignore-scripts` (no `--force`, no `--legacy-peer-deps`): `npm ls` resolves one
deduped `aws-cdk-lib` `2.279.0`, one `@theory-cloud/apptheory-cdk` `7.12.1`, one `@theory-cloud/apptheory` `7.12.1`
and one `@theory-cloud/tabletheory-ts` `7.2.4` in each project, the `overrides` blocks for
`@theory-cloud/tabletheory-ts` and `aws-cdk-lib` are untouched, and `scripts/verify-npm-audit.sh` passes on all three
with the allowlist untouched. The CDK `inBundle` entries are preserved in both infrastructure lockfiles.

### The harness runner moves with the runtime

`scripts/local/examples-local.json` pins `apptheory-local` at the same tag as the runtime, so
`profile.apptheoryRunner.version` moves `v7.12.0` -> `v7.12.1`. Unlike the runtime package, the runner's own code does
move in this release: the Go `internal/localrunner` TTL reader now accepts DynamoDB TTL numbers in decimal and exponent
spellings. Every `go install github.com/theory-cloud/apptheory/v7/cmd/apptheory-local@v7.12.1` command and
`…/apptheory-local/v7.12.1/bin` `GOBIN` path in these docs moved with the pin. The upstream
`docs/examples/local-runner.md` the docs link to is byte-identical at `v7.12.0` and `v7.12.1`, and the
`#declared-ports` and `#run-your-own-app` anchors those links now carry resolve against its headings
(`#run-your-own-app` is the section that shows the install/run command; upstream has no
`#install-the-command` heading, so this PR also repointed the two pre-existing dead
`#install-the-command` links to `#run-your-own-app`).

## 7.12.0 (runtime + CDK) / 7.2.4 Compatibility Impact

AppTheory `v7.11.0` -> `v7.12.0` for the runtime and the CDK package, and TableTheory `v7.2.2` -> `v7.2.4`. It is a
pin move, not a shape change: no source, example, template or snapshot moves, and `aws-cdk-lib` stays at `2.279.0`
because `v7.12.0`'s CDK package still declares that exact peer. `v7.12.0` does carry one breaking runtime change —
`CORSConfig.allowMethods` — and FaceTheory is not a consumer of it, which the grep below records.

- AppTheory `v7.12.0`: published `2026-12-23T11:47:19Z` from `main` `1d2d532003676220463f4bea342477b1d2c12b9d` (the
  release-please release-PR merge commit; `object.type = commit`, so the tag names the commit directly, and
  `refs/tags/cdk-go/apptheorycdk/v7.12.0` names the same commit). `immutable: true`, not a draft, not a prerelease, and
  `releases/latest` for the repository. Both `package.json` files report `7.12.0`.
- TableTheory `v7.2.4`: published `2026-12-22T20:10:56Z` from `main` `c36d79d7bec97d991612f3d993a764a7dc2d8684`
  (again a direct commit ref). `immutable: true`, not a draft, not a prerelease. `package.json` reports `7.2.4`.

Every asset was downloaded from the release and hashed before a pin moved: the runtime tarball is 604069 bytes,
SHA-256 `8a97b5621f41b41eb4083cec2cc51db1e149fadc517ce6a2e60849e4326721be`; the CDK tarball 1097125 bytes,
`39e7658fcf6909d9539bdf7e418563a18a9c428ff720d46a9225ac5e95b1d9a3`; the TableTheory tarball 237541 bytes,
`c18089a845b5cbc2846cdf5c1874d211c7402c528ffffefeeb879c1c1fd2cf81`. All three match the release's own sums file and
GitHub's reported asset digest, and every lockfile records the matching SHA-512 integrity (§Release Asset SHA-256).

### `CORSConfig.allowMethods` is the one breaking runtime change, and FaceTheory does not use it

`dist/app.d.ts` gains `allowMethods?: string[]` on `CORSConfig`, and the preflight answer is now the declared method
set: the runtime never echoes `Access-Control-Request-Method`, and an omitted or explicitly empty set answers no
`Access-Control-Allow-Methods` header at all rather than falling back to an echo of whatever the caller asked for. The
CDK side moves with it — `lib/cors.ts` gains `DEFAULT_CORS_ALLOW_METHODS` and `normalizeCorsAllowMethods`,
`AppTheoryHttpApi`'s `allowMethods` prop is documented as that same exact declared set, and a set that normalizes to
nothing is refused at synthesis instead of deployed.

FaceTheory declares no CORS policy anywhere, so there is nothing to update and no assertion to weaken. `git grep -in
"cors"` over the repository matches prose only — the local harness's named gaps in `docs/examples/local-harness.md`,
the two infrastructure READMEs, `scripts/local/examples-local.json` and `scripts/local/lib/runners.mjs` — with zero
matches anywhere under `ts/src`, `ts/test`, `ts/examples`, `infra/apptheory-ssr-site/lib`,
`infra/apptheory-ssr-site/test`, `infra/apptheory-ssg-isr-site/lib` or `infra/apptheory-ssg-isr-site/test`. `git
grep -in "allowMethods\|CORSConfig\|preflight"` matches only FaceTheory's own streaming preflight
(`StreamPreflightError`, `ts/src/app.ts`) and the harness's own preflight checks, nothing from AppTheory's CORS
surface. A consumer of `@theory-cloud/apptheory`'s `CORSConfig` that relied on the echo must now declare its method
list; FaceTheory never did.

### TableTheory `7.2.2` -> `7.2.4` is again a version field and dev ranges

Both tarballs were extracted and diffed (`diff -r`). The file inventory is identical — 348 files in each — and the
entire difference is `package.json`: the version, the three `devDependencies` `@aws-sdk/client-*` ranges
`^3.1189.0` -> `^3.1194.0` (`dynamodb`, `kms`, `sts`), `@typescript-eslint/eslint-plugin` `^8.75.0` -> `^8.76.0` and
`prettier` `^3.10.2` -> `^3.10.3`. No compiled output, type declaration, schema or peer range moves.

### The AppTheory runtime diff is four compiled modules and the package manifest

The `v7.12.0` runtime tarball carries the same 315-file inventory as `v7.11.0`; the changed files are the nine that
matter — `dist/app.js`, `dist/app.d.ts`, `dist/mcpfacade.js`, `dist/mcpfacade.d.ts` with their source maps, and
`package.json`. The manifest moves the version, the `@aws-sdk/*` floor `^3.1189.0` -> `^3.1194.0` on all seven
`@aws-sdk/*` dependencies, its own `@theory-cloud/tabletheory-ts` declaration to the `v7.2.4` tarball with the
`sha512-o3R4gnns…` integrity this file pins, and five dev-tool ranges. `mcpfacade` adds the dynamic-client-registration
redirect-URI rule contract (`DCR_APPLICATION_TYPE_WEB`/`_NATIVE`, `DCRRedirectReason`, `DCRRedirectVerdict`) —
additive, and nothing FaceTheory calls.

Because the runtime declares the `v7.2.4` tarball with that same integrity, the upstream declaration, the `overrides`
entry and the pin name one release again, and the lockfile mirror keeps agreeing with the pin instead of lagging it.

### The AWS SDK closure re-resolves in all three lockfiles

The raised floor moves the `@aws-sdk/*`/`@smithy/*` closure in `ts` and in both infrastructure projects: the
`client-*` family lands on `3.1196.0` (the peer-only `client-dynamodb`, `client-kms` and `client-sts` included, now
that the floor is above the `3.1191.0` they sat on), `@smithy/core` `3.42.1` -> `3.43.3`, `@aws-sdk/core`
`3.982.0` -> `3.982.2`, and the credential-provider, `middleware-*` and `nested-clients` ranges follow inside the new
floor. Nothing outside that closure moves. In `ts` the closure also dedupes — seventeen nested `@aws-sdk/*` and
`@smithy/core` copies collapse into the top-level ones, the lockfile goes from 529 to 512 recorded nodes and no node
is added; `infra/apptheory-ssr-site` drops one nested `@aws-sdk/token-providers` copy (129 -> 128) and
`infra/apptheory-ssg-isr-site` keeps 129. The CDK `inBundle` entries are preserved in both infrastructure lockfiles.

All three lockfiles were regenerated on this tree with a real `npm install --ignore-scripts` and validated with a real
`npm ci --ignore-scripts` (no `--force`, no `--legacy-peer-deps`): `npm ls` resolves one deduped `aws-cdk-lib`
`2.279.0`, one `@theory-cloud/apptheory-cdk` `7.12.0` and one `@theory-cloud/tabletheory-ts` `7.2.4` in each project,
and `scripts/verify-npm-audit.sh` passes on all three with the allowlist untouched.

### The CDK package grows five modules and the templates do not move

`@theory-cloud/apptheory-cdk` `v7.12.0` publishes 236 files against 221: fifteen new files —
`lib/http-stage-throttling.*`, `lib/protected-public-api.*`, `lib/protected-public-api-rules.*`,
`lib/private/api-default-endpoint-posture.*` and `lib/private/protected-api-decision-log.*` — with 94 modified.
`peerDependencies.aws-cdk-lib` is still **exactly** `2.279.0` and `constructs` `^10.8.1`, so neither moves and the
nested `@theory-cloud/apptheory-cdk` override stays at `2.279.0`. Stage throttling is now written onto the stage the
stack already has (`applyStageThrottle`) rather than through a stage of its own, so enabling or changing a throttle is
an in-place property update.

Both reference stacks were synthesized and tested on this tree: `npm test` passes 31 and 33 assertions with all four
committed templates byte-identical — `ssr-site-stack` 47771 bytes, `ssr-site-stack.legacy` 49742,
`ssg-isr-site-stack` 60954, `ssg-isr-site-stack.legacy` 62733. The stacks bundle the pinned runtime, whose
`dist/app.js` and `dist/mcpfacade.js` do change here, and the templates still hold because the committed snapshots pin
the `<locally-built-bundle-sha256>.zip` placeholder rather than a local hash (THE-3839), which is what keeps a
bundle-hash move out of them.

### The harness runner moves with the runtime

`scripts/local/examples-local.json` pins `apptheory-local` at the same tag as the runtime, so
`profile.apptheoryRunner.version` moves `v7.11.0` -> `v7.12.0`. Its `docker-profile` selection document is
byte-identical at `v7.11.0` and `v7.12.0` on this host — SHA-256
`42d23171b50c6dacb819a4d9b8d48c84e5397f3ff4fd5efd69cb4d5970b4d97f` for both — same schema, same
`unix:///Users/theorycloud/.colima/default/docker.sock` endpoint, same considered-context list with the same
per-context errors, so the container-bound evidence profiles select the daemon they selected before. Nothing here
switches a docker context or starts or stops a container engine.

## 7.11.0 (runtime + CDK) / 7.2.2 Compatibility Impact

Two upstream releases landed after the 2026-12-13 wave and this change takes both: AppTheory `v7.9.0` -> `v7.11.0`
for the runtime and the CDK package, and TableTheory `v7.2.0` -> `v7.2.2`. It is a pin move, not a shape change. No
source, example, template or snapshot moves, and `aws-cdk-lib` stays at `2.279.0` because `v7.11.0`'s CDK package
declares that exact peer. The same change carries the Dependabot round this wave had waiting (`#691`, `#692`, `#693`:
the `ts` runtime tooling group, both infrastructure groups, and the `aws-cdk` CLI `2.1149.0` -> `2.1150.0`), none of
which moves a template either.

- AppTheory `v7.11.0`: published `2026-12-16T14:39:51Z` from `main` `27877cef6600da087d1f63e31d108c29c1ae50f8`
  (`object.type = commit`, so the tag names the commit directly). `immutable: true`, not a draft, not a prerelease, and
  `releases/latest` for the repository. Both `package.json` files report `7.11.0`.
- TableTheory `v7.2.2`: published `2026-12-16T00:24:15Z` from `main` `413f60fd4650f1262b4204c2be5707d52be216e2`
  (again a direct commit ref). `immutable: true`, not a draft, not a prerelease. `package.json` reports `7.2.2`.

### The runtime pin moves, so its declaration gap closes

`@theory-cloud/apptheory` `v7.8.0` declared `@theory-cloud/tabletheory-ts` as the `v7.1.0` tarball URL, which is why
every lockfile mirrored a `v7.1.0` node inside `node_modules/@theory-cloud/apptheory` while the `overrides` entry
resolved the node to `7.2.0` (§7.9.0 (CDK) / aws-cdk-lib 2.279.0 / 7.2.0 Compatibility Impact, "One upstream
declaration, the pin still leads it"). `v7.11.0` declares the `v7.2.2` tarball, integrity and all, so the upstream
declaration, the override and the pin name one release and the mirrored declaration is no longer behind the pin. The
`overrides` entry stays: it is what stops a future runtime whose own declaration lags the pin from installing a second,
older TableTheory beside it.

### TableTheory `7.2.0` -> `7.2.2` is a version field and dev ranges

Both tarballs were extracted and diffed (`diff -r`). The file inventory is identical — 348 files in each — and the
entire difference is 27 lines of `package.json`: the version, three `devDependencies` `@aws-sdk/client-*` ranges
`^3.1186.0` -> `^3.1189.0`, and four tooling ranges (`@types/node`, `@typescript-eslint/eslint-plugin`, `eslint`,
`tsx`). No compiled output, type declaration, schema or peer range moves — `client-dynamodb`, `client-kms` and
`client-sts` stay peers at `^3.1092.0` — so nothing FaceTheory compiles against or ships changes with it.

### The AWS SDK closure re-resolves, and collapses in `ts`

`v7.11.0` raises its `@aws-sdk/*` floor from `^3.1186.0` to `^3.1189.0`, so all three lockfiles re-resolve that
closure: the same consequence the `v7.8.0` move had, and the one place to expect churn beyond the pinned nodes. In `ts`
the closure also dedupes — nineteen nested `@aws-sdk/core`, `@smithy/core` and `xml-builder` copies collapse into the
top-level ones — which is why that lockfile loses more lines than it gains while the installed package count falls from
434 to 415. The two infrastructure lockfiles change the three pinned nodes and that closure only, adding and removing
nothing.

### What is synthesized does not move

Both reference stacks were synthesized before and after the move and all four committed templates are byte-identical:
`ssr-site-stack` 47771 bytes, `ssr-site-stack.legacy` 49742, `ssg-isr-site-stack` 60954, `ssg-isr-site-stack.legacy`
62733. `npm test` passes 31 and 33 assertions with no snapshot change. That is the expected outcome rather than a lucky
one: the only provider asset identity in either template comes from the `aws-cdk-lib` this repository pins, and that
pin does not move, so `AwsCliLayer` and the other CDK-owned provider bundles stay at
`5282dd8834f72989d02d8e1285759607802733a5bc576f84714b2e486d797fef.zip`,
`6dba3da2af96b69a187d689b326e5272b9abc8671c0427845a8bed243e02877d.zip` and
`a12efc822af4855efaddc35cac5d42dfa7a132ded579c17dbca95a4a89d0db43.zip`. Neither stack declares a `Mappings`
section in either template, so the `aws-eusc` CloudFront partition entry the `2.279.0` pin added still never reaches
them. A pin move that does change that `aws-cdk-lib` pin still owes both snapshots a regeneration; this one does not.

### The harness runner moves with the runtime

`scripts/local/examples-local.json` pins `apptheory-local` at the same tag as the runtime, as it did for `v7.8.0`, so
the harness keeps one AppTheory tag end to end. Its `docker-profile` selection document is byte-identical at `v7.8.0`
and `v7.11.0` on this host — same schema, same `unix://` endpoint, same considered-context list with the same
per-context errors — so the container-bound evidence profiles select the daemon they selected before. Nothing here
switches a docker context or starts or stops a container engine.

## 2026-12-30 Dependabot Folding (`glob` GHSA-c2rc-mfgr-7g6v + GHSA-ph72-6qx5-m2gq) Compatibility Impact

Two Dependabot alerts name the non-bundled `glob` in `ts/package-lock.json`: `#123` `GHSA-c2rc-mfgr-7g6v`
(`CVE-2026-162274`, medium, published `2026-12-30T21:09:16Z`, "Absolute `ignore` pattern silently bypassed when the
`root` path contains a literal backslash on POSIX", affected `>= 14.0.0, < 14.0.9` and `>= 15.0.0, < 15.0.3`, first
patched `14.0.9` / `15.0.3`) and `#124` `GHSA-ph72-6qx5-m2gq` (`CVE-2026-162270`, medium, published
`2026-12-30T21:25:41Z`, "`includeChildMatches:false` ignore pattern built from unescaped directory name leaks children
and suppresses siblings", affected `>= 10.4.0, <= 15.0.4`, first patched `15.0.5`). `15.0.5` is the only release that
clears both, so `ts/package.json` `overrides.glob` moves `14.0.8` -> `15.0.5` and `ts/package-lock.json` is regenerated
from the manifest.

### `glob` is a transitive devDependency of the coverage runner, not a FaceTheory dependency

`glob` is declared in neither `dependencies` nor `devDependencies` of `ts/package.json`. The only chain that reaches it
is `c8@12.0.0` — the coverage runner behind `npm run coverage` — -> `test-exclude@8.0.0` -> `glob`. `test-exclude`
declares `glob: ^13.0.6`, so no package in the tree asks for a `14.x`; the `overrides.glob` pin is the only reason
`14.0.8` was resolved at all, and it is what this change moves. No tracked file outside the lockfile imports it:
`git grep -nE "from 'glob'|require\('glob'\)|from 'glob/"` over the repository returns nothing, so no FaceTheory
source, test, example, local-harness script or infrastructure project can change behaviour here, and no
determinism-sensitive path (head emission, style extraction, ISR cache state, router) is touched by the major.

### The one consumer's calls are unchanged in `15.0.5`

`test-exclude@8.0.0`'s `index.js` does `const { glob } = require('glob')`, then calls `glob.sync(patterns, { cwd,
nodir: true, dot: true, posix: true, ignore })` and `await glob(patterns, ...)` with that same option object. Read from
the published `15.0.5` package rather than assumed: it still ships a CommonJS entry (`main` and
`exports["."].require.default` both point at `dist/commonjs/index.min.js`), the exported `glob` function still carries
`.sync`, and `nodir`, `dot`, `posix` and `ignore` are all still declared in `GlobOptions`. `glob` `15.0.5` declares
`node: 20 || >=22`, which the repository `engines.node` floor (`>=22`) and all three CI Node floors (`22`, `24`, `26`)
satisfy.

### The lockfile diff is three nodes

`npm install --package-lock-only --ignore-scripts` in `ts` moves exactly:

- `node_modules/glob` `14.0.8` -> `15.0.5` (now `minimatch: ^11.0.13` and `path-scurry: ^4.1.2`; its direct `minipass`
  dependency is gone);
- `node_modules/path-scurry` `3.0.0` -> `4.1.8` — the head of the `^4.1.2` range `glob` `15.0.5` asks for, which has no
  runtime dependencies of its own;
- `node_modules/minipass` `7.1.3` removed — `glob` `14` and `path-scurry` `3` were its only two consumers.

`lockfileVersion` stays `3`, `minimatch` stays the `11.0.31` override (`glob` `15.0.5` asks for `^11.0.13`, already
inside it), and no other node in the lock moves. The result was validated with a real `npm ci` and `npm ls glob` reports
`glob@15.0.5 overridden` on the single `c8 -> test-exclude` chain.

`npm audit` in `ts` after the change reports exactly one remaining chain — the bundled
`node_modules/aws-cdk-lib/node_modules/minimatch` `11.0.12` (`GHSA-p9q2-3w37-w9wr`, "No fix available") that
§Active exceptions already covers — and neither `glob` advisory. Nothing was added to, widened in, or renewed in
`gov-infra/planning/facetheory-supply-chain-allowlist.txt` for this change: the fix removes a finding rather than
excepting one, and the exception file is untouched.

`#123` and `#124` close on Dependabot's dependency-graph scan of the default branch after this change merges, not
before; the three bundled `minimatch` alerts (`#120`-`#122`) stay open and undismissed for the reason recorded in the
section below. `15.0.5` is the minimum release that clears both advisories; the `latest` dist-tag at the time of the
change is `15.0.20`, and a later move inside the `15` line is a separate, auditable change.

## 2026-12-30 Dependabot Folding (`minimatch` GHSA-p9q2-3w37-w9wr) Compatibility Impact

`GHSA-p9q2-3w37-w9wr` (`CVE-2026-162207`, published `2026-12-30T00:40:10Z`, moderate): "Superlinear Compile-Time CPU
DoS in mergeRows via Repeated #mergeKeys Recomputation". Affected range `>= 11.0.0, < 11.0.25`, first patched
`11.0.25`. Every copy in this repository is a development dependency, and the advisory arrived after the evidence
records this tree previously carried were produced.

### What moved

`ts/package.json` overrides `minimatch` to `11.0.31` — the newest published release (`latest` dist-tag at the time of
the change) — and `brace-expansion` to `5.1.6`, because every patched `minimatch`, `11.0.25` included, declares
`brace-expansion: ^5.1.6`; leaving the override at `5.0.12` would have pinned a version outside the range the fixed
`minimatch` asks for. `ts/package-lock.json` is regenerated from the manifest, so every non-bundled chain (`eslint`,
`@eslint/config-array`, `@typescript-eslint/*`, `glob`, `test-exclude`, `c8`) now dedupes onto one `minimatch`
`11.0.31`, and the lockfile diff is confined to `minimatch`, `brace-expansion` and `@isaacs/nonrecursive-glob-match`.

Folded alongside it, each as its own commit: the `ts-runtime` group (`@aws-sdk/client-s3`, `@typescript-eslint/eslint-plugin`,
`antd`, `globals`, `rollup` `5.0.4` -> `5.2.1`, `vite` `^8.4.2` -> `^8.4.6`, with the three rollup version anchors),
the two `infra-sites` groups (`aws-cdk` CLI `2.1151.0` -> `2.1152.0` in both projects, plus `@aws-sdk/client-s3` and
`@aws-sdk/client-dynamodb` in `apptheory-ssg-isr-site`), the `docs` bundle (`csv` `3.3.7` -> `3.4.0`, reproduced
byte-identically by `bundle lock`), and the `github-actions` group (`release-please-action` `v5.0.2` -> `v5.0.4`,
`upload-pages-artifact` `v5.0.0` -> `v5.0.1`, `configure-aws-credentials` `v6.3.2` -> `v6.3.3`). Every action SHA was
checked against its upstream tag, and `release-please-action` `v5.0.4` still runs on `node24`, so the reviewed pin
recorded in `scripts/test-release-workflow-changelog-preservation.sh` moves with it rather than being relaxed.

Under `rollup` `5.2.1` and `vite` `8.4.6` (which brings `rolldown` `1.6.0`), the TypeScript suite
(`scripts/verify-ts-suite.sh`: typecheck, lint, format check, examples readmes, docs export map, unit tests, coverage,
engines floor, Lambda runtime deprecations), the two infrastructure synth suites
(`scripts/verify-infra-sites.sh`) and every Vite and SSG example build pass on this tree. `aws-cdk-lib` stays at
`2.279.0`, the exact peer `@theory-cloud/apptheory-cdk` `v7.12.1` declares, so the synthesized templates do not move.

### The bundled `minimatch` cannot move, so alerts #120-#122 stay open

`node_modules/aws-cdk-lib/node_modules/minimatch` is **bundled**: the lockfile records it with `inBundle: true` and no
`resolved`/`integrity`, because the file comes out of the published `aws-cdk-lib` tarball. `npm audit
--package-lock-only` in `ts` now reports exactly one finding — that node, `11.0.12`, marked **"No fix available"** —
and the two `infra/` lockfiles have no other `minimatch` at all.

Read from the registry rather than assumed: `aws-cdk-lib` `2.279.0` bundles `minimatch` `11.0.12`, and the newest
published `aws-cdk-lib`, `2.280.1`, bundles `11.0.22` — still inside the affected range. No published `aws-cdk-lib`
ships the patched `minimatch` today, and npm overrides do not reach bundled content, so the three Dependabot alerts
(`#120` `ts/package-lock.json`, `#121` `infra/apptheory-ssr-site/package-lock.json`, `#122`
`infra/apptheory-ssg-isr-site/package-lock.json`) cannot close by dependency state from this repository.

The consequences were visible in CI and are recorded here because they shaped the ruling: `scripts/verify-npm-audit.sh`
failed on `ts` for that bundled node alone, and with it `SEC-1` of `gov-infra/verifiers/gov-verify-rubric.sh`, so the
`rubric` evidence record could not be produced as `PASS` on this tree while the gate reported an uncovered finding.

Closure needed one of two things, neither of them this repository's to decide alone:

- an `aws-cdk-lib` release that bundles `minimatch` `11.0.25` or later, reached through the `@theory-cloud/apptheory-cdk`
  peer pin that admits it (an AppTheory pin move, as `2.279.0` was in §Resolved 2026-12-13); or
- an operator-ruled scoped, self-expiring allowlist entry for exactly this advisory, package, version, node path and
  project set.

The second was ruled on 2026-12-30 (Option A) and is in force: one scoped, self-expiring entry covers
`GHSA-p9q2-3w37-w9wr` at the bundled node only, for the three audited projects, expiring `2027-01-06`, with no other
cover of any kind. §Active exceptions records the exact entry, its scope and its removal condition; the finding stays
printed in the SEC-1 evidence on every passing run, the three alerts stay open, and the first branch above is still
what retires the entry.

## 2026-12-22 Dependabot Consolidation (`rollup` 5.0.4) Compatibility Impact

A `staging -> premain` promotion is blocked while a Dependabot PR is open against `staging` (the standing
dependency-intake gate), so this change takes the three waiting Dependabot rounds — `#704` (the `ts` runtime tooling
group), `#705` (the `infra/apptheory-ssg-isr-site` group) and `#706` (the `infra/apptheory-ssr-site` group) — into one
steward PR cut from current `staging`. It is not an upstream pin move: AppTheory stays `v7.11.0`, TableTheory
`v7.2.2`, `aws-cdk-lib` `2.279.0`, and the Go floor `1.27.5`.

Taken verbatim from the three PRs:

- `ts`: `@aws-sdk/client-s3` `^3.1189.0` -> `^3.1194.0`, `@types/react` `^19.3.3` -> `^19.3.4`,
  `@vue/server-renderer` `^3.5.47` -> `^3.5.48`, `antd` `^6.7.3` -> `^6.7.4`, `prettier` `^3.10.2` -> `^3.10.3`,
  `rollup` `4.70.2` -> `5.0.4` (major), `svelte` `^5.60.2` -> `^5.62.0`, `tsx` `^4.23.13` -> `^4.23.16`,
  `vue` `^3.5.47` -> `^3.5.48`.
- `infra/apptheory-ssg-isr-site`: `@aws-sdk/client-dynamodb` and `@aws-sdk/client-s3` `^3.1189.0` -> `^3.1194.0`,
  `aws-cdk` `2.1150.0` -> `2.1151.0`, `tsx` `^4.23.13` -> `^4.23.16`, `typescript` `^7.0.2` -> `^7.1.2`.
- `infra/apptheory-ssr-site`: `aws-cdk` `2.1150.0` -> `2.1151.0`, `tsx` `^4.23.13` -> `^4.23.16`,
  `typescript` `^7.0.2` -> `^7.1.2`.

All three lockfiles were regenerated on this tree with `npm install --package-lock-only` rather than cherry-picked
from Dependabot's commits, so each closure re-resolves to what those ranges now admit: `ts` lands `svelte@5.63.0`
(the `^5.62.0` range's current head) and `@aws-sdk/client-s3@3.1195.0`, and both infrastructure projects land
`@aws-sdk/client-s3@3.1195.0` and `typescript@7.1.2`. The `overrides` are untouched and still resolve exactly as
before — `brace-expansion` `5.0.12`, `glob` `14.0.8`, `minimatch` `11.0.12`, `postcss` `8.5.25` — and
`scripts/verify-npm-audit.sh` passes for `ts` and both infrastructure projects with the allowlist unchanged.

### `rollup` `4.70.2` -> `5.0.4` is the one major, and it was vetted on this tree

`rollup` is a `ts` devDependency only; it reaches the build through `vite@8.4.4` and `rollup-plugin-svelte@7.2.3`,
whose peer range `rollup: ">=2.0.0"` admits the major without any override. With rollup 5.0.4 installed, the
following all ran green here:

- every Svelte Vite build — `example:vite:svelte:build`, `example:vite:svelte:library:build`,
  `example:vite:svelte:strict-csp:build`;
- the Vue and React Vite builds (`example:vite:vue:build`, `example:vite:vue:strict-csp:build`,
  `example:vite:ssr:build`, `example:vite:react:strict-csp:build`) and both SSG builds (`example:vue:ssg:build`,
  `example:ssg:build`);
- the generated-starter path, which is the consumer-visible one: `facetheory create` scaffolds the Svelte starter and
  that starter's `vite build` runs under rollup 5.0.4 (`test/unit/create-cli.test.ts`);
- the `ts` unit suite, the pack/consumer-install proofs, and the three evidence floors.

No Rollup config or output option had to change. Every build here goes through Vite's rollup wrapper with the
default output shape, and nothing in this repository uses a plugin hook or option the 5.0 line removed.

Three version anchors record the *selected* replacement toolchain rather than a release under test, so they move
with it — a generator that kept scaffolding the old major would be exactly the drift they exist to catch:

- `ts/test/unit/svelte-toolchain-dependencies.test.ts`: `SELECTED_VERSIONS.rollup` `4.70.2` -> `5.0.4`, and the
  manifest's `svelte` range assertion `^5.60.2` -> `^5.62.0`;
- `ts/src/create-templates/index.ts`: the `rollup` fallback the generator renders when the manifest does not supply
  the version, `4.70.2` -> `5.0.4`;
- `ts/test/unit/create-cli.test.ts`: the generated Svelte starter's `rollup` pin, `4.70.2` -> `5.0.4`.

### `prettier` `3.10.3` reformats nothing

`npm run format:check` passes on the tracked package manifests, docs and workflows it guards, and
`verify-format-gate` reports PASS over the same set, so this round carries no formatting-only diff.

### `aws-cdk` CLI `2.1151.0` still pairs with `aws-cdk-lib` `2.279.0`, and the templates do not move

`aws-cdk-lib` stays at `2.279.0` in all three projects, as it must: `@theory-cloud/apptheory-cdk` `v7.11.0`
declares it as an exact peer. Both reference stacks were synthesized and compared against their committed
snapshots — `npm test` passes 31 assertions in `infra/apptheory-ssr-site` and 33 in
`infra/apptheory-ssg-isr-site` with no snapshot change, and the four committed templates are byte-identical to the
round before (`ssr-site-stack` 47771 bytes, `ssr-site-stack.legacy` 49742, `ssg-isr-site-stack` 60954,
`ssg-isr-site-stack.legacy` 62733). The CLI itself reports `2.1151.0 (build a163dc3)` in both projects.

`typescript` `7.1.2` in those two projects is a compiler-only move: it typechecks the same stacks and changes no
synthesized output, which the unchanged snapshots are the evidence for.

## 7.9.0 (CDK) / aws-cdk-lib 2.279.0 / 7.2.0 Compatibility Impact

This is the AWS-CDK and TableTheory leg of the 2026-12-13 wave, and it is a pin move plus a retirement rather than a
shape change: `@theory-cloud/apptheory-cdk` `v7.8.0` -> `v7.9.0`, `aws-cdk-lib` `2.278.0` -> `2.279.0` in the three
CDK projects, and TableTheory `v7.1.0` -> `v7.2.0`. Both releases are immutable GitHub Releases, and every asset was
downloaded and hashed here before a pin moved (see §Release Asset SHA-256).

- AppTheory `v7.9.0`: published `2026-12-13T20:26:19Z` from `main` `beff628abb93cffdf718bfe20439095b60194254`
  (`object.type = commit`, so the tag names the commit directly). `immutable: true`, not a draft, not a prerelease.
  The CDK `package.json` reports `7.9.0`; the runtime `package.json` in the same release reports `7.9.0` too, but the
  runtime pin stayed at `v7.8.0` for that wave (§Pins records the current pins, and §7.11.0 the move that closed the gap).
- TableTheory `v7.2.0`: published `2026-12-13T13:46:37Z` from `main` `16cd2975dd956da17547e0df03db2bf8859a1108`
  (again a direct commit ref). `immutable: true`, not a draft, not a prerelease. `package.json` reports `7.2.0`.

### The exact peer is what forces the pair

`@theory-cloud/apptheory-cdk` `v7.8.0` declares `peerDependencies.aws-cdk-lib` exactly `2.278.0`, and `v7.9.0` declares
it exactly `2.279.0`. A committed-lock install of `2.279.0` under the `7.8.0` CDK package therefore fails closed in
the resolver, which is why the two pins move together in `ts`, `infra/apptheory-ssr-site` and
`infra/apptheory-ssg-isr-site` and why the nested `@theory-cloud/apptheory-cdk` -> `aws-cdk-lib` `overrides` entry in
each manifest moves to `2.279.0` with them: an override that still forced `2.278.0` beneath a package whose exact peer
is `2.279.0` would contradict the peer it sits under.

### `aws-cdk-lib` 2.279.0 bundles the fixed `minimatch`, so the exception is retired

2.278.0 shipped `minimatch` `11.0.9` inside its own published tarball — the copy `GHSA-3924-r96c-gp9w` affected and
the only copy no override or `npm update` could reach. 2.279.0 ships `minimatch` **`11.0.12`** and
`brace-expansion` **`5.1.4`** at `node_modules/aws-cdk-lib/node_modules/`, which meets the removal condition the
scoped allowlist entry recorded ("delete this entry when the shipped aws-cdk-lib bundles minimatch >= 11.0.10"). The
entry is deleted in this change rather than extended; §Known Audit Exceptions records the retirement and the
`aws-eusc`/`aws-cn` partition mapping delta a CloudFront-aliasing stack would pick up.

### Declaration-file diff, the surface FaceTheory compiles against

Both CDK tarballs were extracted and diffed (`diff -rq`) before this pin move. 54 of 221 files differ, and every
differing line is one of:

- the JSII runtime-type stamp on a class (`.jsii` `version` `7.8.0` -> `7.9.0`, `fingerprint`, and the `.jsii`
  `aws-cdk-lib` submodule entries the new `aws-cdk-lib` adds, e.g. `aws-cdk-lib.aws_amplifygen3`, `aws_apiportal`);
- `package.json` `version` `7.8.0` -> `7.9.0` and its two `aws-cdk-lib` peer/`devDependencies` lines
  `2.278.0` -> `2.279.0`.

The type model is otherwise identical: 199 types in both, and **zero** types differ once the version stamps are
normalised. No construct shape, prop or method moves.

The TableTheory tarballs differ in exactly one file: `package.json`, `version` `7.1.0` -> `7.2.0`. `v7.2.0` changes no
published library, so this leg is a pin move and nothing else.

### What the two infrastructure snapshots show

Both reference stacks were synthesized before and after the move and the templates diffed. The only difference is
**provider asset identity**: the `AwsCliLayer` asset `S3Key` moves
`fa8e14e761e0a29058a42409f160eea065c3dd13909951db47e4a0f1c44f01aa.zip` ->
`5282dd8834f72989d02d8e1285759607802733a5bc576f84714b2e486d797fef.zip`, at three occurrences in the SSR stack and
four in the SSG/ISR stack. That hash is the CDK-provided `awscli` layer zip, and it moves because `aws-cdk-lib`
`2.279.0` raises `@aws-cdk/asset-awscli-v1` `2.2.297` -> `2.2.298` (the only non-`@theory-cloud` node the bump
moves, besides the `aws-cdk-lib` bundled tree itself). No CloudFormation resource, property, IAM statement, route or
output changes, and neither template declares a `Mappings` section at all — so the `AWSCloudFrontPartitionHostedZoneIdMap`
entry `2.279.0` adds for `aws-eusc` does not reach either reference stack: neither aliases a Route 53 record to a
CloudFront distribution directly, nor through an AppTheory construct.

### No source adaptation was required

The reference stacks import `AppTheorySsrSite`/`AppTheorySsgIsrSite` properties that do not move, and the pinned
`@theory-cloud/apptheory` runtime is untouched, so no FaceTheory source, test, example or handler changes. All three
projects re-install from their committed lockfiles with `npm ci` (no `--force`, no `--legacy-peer-deps`), every project
resolves one deduped `aws-cdk-lib` `2.279.0` and one bundled `minimatch` `11.0.12`, and `npm audit` is clean in all
three. The two committed `infra/` snapshots are regenerated for the provider asset identity above; nothing else in
them moves.

### One upstream declaration, the pin still leads it

`@theory-cloud/apptheory` `v7.8.0` — the runtime pin, which does not move here — declares
`@theory-cloud/tabletheory-ts` as the `v7.1.0` tarball URL, so each lockfile still records that URL once, inside the
`dependencies` of the `node_modules/@theory-cloud/apptheory` node. It is the upstream package's own declaration
mirrored by npm, not a FaceTheory pin: the `@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` `overrides`
entry in each manifest names `v7.2.0`, so the resolved node is `7.2.0` in all three projects
(`sha512-im1Xa9UisJevpX+SLgIQWOyKLWeH6qiFgK8xveFeTz6PbxpWM8unmWmDh8Or9sBzmwLe6JgtbxzWXy7XOxx+Xw==`, the digest of
the `v7.2.0` asset) and no second TableTheory copy is installed. Moving the runtime pin would move this declaration
with it; that is a separate AppTheory pin decision, and it is not taken here. It was taken in §7.11.0 (runtime + CDK) /
7.2.2 Compatibility Impact, where the runtime pin moved and this declaration followed it.

## 7.8.0 / 7.1.0 Minor Compatibility Impact

This is the release wave's FaceTheory leg: Go `1.27.4` -> `1.27.5`, AppTheory `v7.7.0` -> `v7.8.0`, TableTheory
`v7.0.1` -> `v7.1.0`. Both releases are immutable GitHub Releases and every asset was downloaded and hashed before
pinning (see §Release Asset SHA-256).

- AppTheory `v7.8.0`: published `2026-12-12T03:47:58Z` from `main` `0c6a5d629e1fa427002f6c2fa9bf1ec5bf71c524`
  (`object.type = commit`, so the tag names the commit directly). `immutable: true`, not a draft, not a prerelease.
  Both `package.json` files report `7.8.0`.
- TableTheory `v7.1.0`: published `2026-12-11T10:19:18Z` from `main` `71f417ccd511bb4b3a06605cdb5052db55e0151b`
  (again a direct commit ref). `immutable: true`, not a draft, not a prerelease. `package.json` reports `7.1.0`.

### The Go floor moves, and `.go-version` follows it

The pinned AppTheory `go.mod` declares `go 1.27` with `toolchain go1.27.5`, and TableTheory `v7.1.0` declares the same
pair. `.go-version` therefore moves to `1.27.5`: pinning `1.27.4` against a module that asks for `toolchain go1.27.5`
invites a toolchain download mid-build on any machine running `GOTOOLCHAIN=auto`, which is exactly the silent
toolchain switch a pin exists to prevent. Every `go` field in `scripts/evidence/validation-gates.json` moves with it.

### The AWS SDK floor moves in this release

Unlike the `v7.5.0` through `v7.7.0` moves, this one is not confined to `@theory-cloud` pin nodes.
`@theory-cloud/apptheory` `v7.8.0` raises its `@aws-sdk/*` floor from `^3.1177.0` to `^3.1186.0`, so the three
lockfiles legitimately re-resolve the AWS SDK and `@smithy/*` closure. That is the one place a reviewer should expect
churn beyond the three pinned nodes (40 package nodes in each infrastructure lockfile), and it is a consequence of the
pin rather than drift: `npm ls @theory-cloud/apptheory` reports `7.8.0` in every project.

`@theory-cloud/apptheory-cdk` `v7.8.0` keeps its exact `aws-cdk-lib` peer at `2.278.0` and `constructs` at `^10.8.1`,
so the bundled toolchain is unchanged and the `overrides` entries stay as they are.

### `apptheory-local` gained `docker-profile`

`v7.8.0` adds `apptheory-local docker-profile [--arch arch] [--docker-host endpoint] [--format json|env]`, which
prints the container daemon a proof should use (`apptheory_local_docker_profile.v1`). `v7.7.0` has no such subcommand;
`scripts/local/examples-local.json` therefore moves to `v7.8.0` and FaceTheory's local harness, its by-hand ISR helper
and `scripts/evidence/collect-in-container.sh` all take their daemon from that one command instead of from whatever
context happens to be current.

### No source adaptation was required

Both `infra/apptheory-ssr-site` and `infra/apptheory-ssg-isr-site` were re-installed from their committed lockfiles
(`npm ci --ignore-scripts`) and re-tested (`npm test`): 31 and 33 assertions pass with **no snapshot change**, so the
synthesized templates are byte-identical across the move. The `ts` package rebuilds, all 434 packages install from the
lockfile, and `npm ls` resolves one `7.8.0` runtime, one `7.8.0` CDK package and one deduped `7.1.0` TableTheory.

## 7.7.0 Patch Compatibility Impact

AppTheory `v7.7.0` is a **patch** on the v7 line and the current AppTheory pin: an immutable GitHub Release published
`2026-11-30T02:04Z` from `main` `9950f274f81b81a3a3aca58ca4773b2cae336429`. Both published assets were downloaded and
verified against the release's `SHA256SUMS.txt` before pinning (see §Release Asset SHA-256), and both `package.json`
files report `7.7.0`.

Four changes, none of them an API removal:

- Subtree-publish pins, which are framework-internal to AppTheory.
- A CI guard binding each publish stage's role and bucket to one account, also framework-internal.
- TableTheory `v7.0.1` in the Go module, the TypeScript package declaration, the Python distributions and the CDK
  package.
- The regenerated CDK artifacts that follow from the version bump.

### Declaration-file diff, the surface FaceTheory compiles against

Both release tarballs were extracted and diffed (`diff -rq`) against `v7.6.0` before this pin move.
`@theory-cloud/apptheory` changes in exactly one file: `package.json`, where the `@theory-cloud/tabletheory-ts`
declaration moves `v7.0.0` -> `v7.0.1` and the `version` field moves to `7.7.0`. Every other emitted file — all 78
`.d.ts` declarations and the whole `dist` tree — is byte-identical, so nothing FaceTheory compiles or imports against
moves.

`@theory-cloud/apptheory-cdk` differs in 52 of its 71 `lib/*.js` files and in `.jsii`, and every changed line is the
JSII runtime-type stamp on a class (`{ fqn: "@theory-cloud/apptheory-cdk.<Type>", version: "7.6.0" }` ->
`"7.7.0"`) plus the `.jsii` model's own `version` and `fingerprint` fields. The type model is otherwise unchanged, so
no construct shape, prop or method moves.

### No adaptation was needed, and why

- The runtime's published code and declarations are byte-identical (above), so no FaceTheory import, type or call had
  anything to follow.
- The CDK differences are JSII metadata, which no synthesized template reads, and both reference stacks import only
  `AppTheorySsrSite`/`AppTheorySsgIsrSite` properties that do not move.
- The subtree-publish pins and the publish-stage account guard belong to AppTheory's own release plumbing; this
  repository neither publishes AppTheory nor reads those workflows.
- The new TableTheory declaration is the release FaceTheory already pins directly (§7.0.1 Patch Compatibility Impact),
  so the transitive path resolves to the node the three lockfiles already carried.

**No FaceTheory source, test, example or template adaptation was required**, and this pin move carries no FaceTheory
public-API change.

### The upstream declaration now agrees with the pin

`@theory-cloud/apptheory` `v7.7.0` declares `@theory-cloud/tabletheory-ts` `v7.0.1` as the pinned tarball URL
(`…/releases/download/v7.0.1/theory-cloud-tabletheory-ts-7.0.1.tgz#sha512-ZsYOK5k8L9h4prLMRsznpkLPbGt3lnUj1t2V4wtMgMUPOLafHv0sx6k6z1++8fbq5OzBg2SOApNj3H4JayLJSw==`)
and its `go.mod` requires `github.com/theory-cloud/tabletheory/v7` `v7.0.1`, so AppTheory's declaration and
FaceTheory's direct pin now name one release. The `@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts`
override therefore no longer changes the resolved version, and it is kept — as it was for the `v7.6.0` / `v7.0.0`
move — so the single-path resolution stays explicit instead of incidental. `npm ls @theory-cloud/tabletheory-ts --all`
reports one deduped `7.0.1` node under `@theory-cloud/apptheory@7.7.0` in all three projects, and a real
`npm ci --ignore-scripts` validates each lockfile against the new tarball integrities.

### The AWS SDK, CDK and Go floors do not move

`@theory-cloud/apptheory` `v7.7.0` keeps the `^3.1177.0` `@aws-sdk/*` floor unchanged, and `@theory-cloud/tabletheory-ts`
keeps its `^3.1092.0` peers at the unmoved `v7.0.1` pin, so no AWS SDK, `@smithy/*` or peer-only node moved: each
lockfile diff is exactly 8 changed lines, all of them `@theory-cloud` pin nodes.

`@theory-cloud/apptheory-cdk` `v7.7.0` keeps its exact `aws-cdk-lib` peer at `2.278.0` (with `constructs ^10.8.1`), so
the bundled toolchain and the §Known Audit Exceptions posture are unchanged; `aws-cdk` (the CLI) stays `2.1149.0`. The
Go floor does not move either: `github.com/theory-cloud/apptheory/v7` at `v7.7.0` declares `go 1.27.4`, exactly what
`.go-version` pins, and its `go.mod` differs from `v7.6.0` only in the TableTheory requirement. The local runner follows
the tag: `scripts/local/examples-local.json` installs `apptheory-local` `v7.7.0`, and `cmd/apptheory-local/main.go` is
byte-identical between the two tags, so the declared ports the harness reads are unchanged.

### Both infra snapshots are byte-identical

Unlike the `v7.5.0` and `v7.6.0` moves, this one changes nothing the reference bundles consume: the pinned runtime's
`dist` is byte-identical and the TableTheory pin does not move, so the esbuild input is the same. §Infra Lockfile Note's
rule is "do not assume the hash is stable"; here it is stable in the other direction — both `apptheory-ssr-site` and
`apptheory-ssg-isr-site` were re-run (`npm test`) and both committed templates are unchanged.

## 7.0.1 Patch Compatibility Impact

TableTheory `v7.0.1` is a **patch** on the `v7.0.0` line and the current TableTheory pin: an immutable GitHub Release
published `2026-11-30T00:03Z` from `main` `19d36e749c8e24098b55c4bbdf6571924b73f919`. The release asset was downloaded
and verified against the release's `tabletheory-SHA256SUMS.txt` before pinning (see §Release Asset SHA-256), and its
`package.json` reports `@theory-cloud/tabletheory-ts` `7.0.1`.

Three changes, none of them an API removal:

- **Managed lifecycle timestamps are always written in UTC** (upstream issue 888). A `created_at`/`updated_at` role is
  now stamped from a UTC clock regardless of the host's local zone, so the stored value no longer depends on the
  writer's `TZ`.
- **A transaction's creation-time pre-reads are batched** (upstream issue 889): they run as one `BatchGetItem` per 100
  keys instead of one `GetItem` per put, inside the execute context (the Go `ctx`, the TypeScript abort signal), match
  keys by canonical value, and deduplicate repeated keys.
- Subtree-publish pins, which are framework-internal to TableTheory.

### Declaration-file diff, the surface FaceTheory compiles against

Both release tarballs were extracted and diffed (`diff -rq`) before this pin move. The changed files are exactly
`dist/client.*` and `dist/lifecycle.*` (plus the package's own version field); every other emitted file is
byte-identical. `dist/index.d.ts` does not move, and the three subpaths FaceTheory imports — `./facetheory`, `./lease`
and `./release-state`, including `dist/facetheory-isr.js` — are byte-identical between `v7.0.0` and `v7.0.1`. The only
declaration change is one added private method (`resolveWriteLifecycleBatch` on the client in `dist/client.d.ts`), and
`dist/lifecycle.*` only gains the batching module behind it (`resolveStoredCreatedAtBatch` and its chunk reader).

### No adaptation was needed, and why

- The UTC change (#888) is unreachable here for the same reason the `v7.0.0` lifecycle change was: this repository has
  no Go module, and the TypeScript side only writes a lifecycle timestamp for a model that declares the role. Both
  FaceTheory ISR models declare only `pk`, `sk` and `ttl` roles, so no FaceTheory write takes the managed path and no
  stored value changes zone.
- The transaction pre-read change (#889) is unreachable because FaceTheory never issues a transaction: the ISR
  metadata store and the lease store write single items through the model client (`git grep -i transact` over `ts/`,
  `infra/` and `scripts/` is empty), so `resolveStoredCreatedAtBatch` is never entered from this consumer.
- The imported subpaths are byte-identical, so the adapter compiles against the same declarations it did on `v7.0.0`.

**No FaceTheory source, test, example or template adaptation was required**, and this pin move carries no FaceTheory
public-API change.

### No workaround became redundant

This repository carries no workaround for either issue — no hand-rolled UTC clock or zone normalization around a
TableTheory write, and no carried `created_at`, because neither path is reachable from FaceTheory (above). The
`Date`-based helpers in `ts/src/*/stitch-admin/` are display formatting in the design-system primitives and never reach
a TableTheory write. The upstream fixes therefore retire nothing in this repository.

### One snapshot moves, and only its asset key

The `apptheory-ssg-isr-site` reference stack imports the TableTheory FaceTheory models, so its bundled Lambda asset
contains the pinned runtime's published code: the changed `dist/client.js` and `dist/lifecycle.js` change the esbuild
output even though the reference handler never calls the batching path. Both of that project's snapshots were
regenerated and only their `Code.S3Key` values moved, exactly as §Infra Lockfile Note requires. The
`apptheory-ssr-site` bundle does not include TableTheory, so its snapshot is byte-identical.

### One upstream declaration, the pin still leads it

`@theory-cloud/apptheory` `v7.6.0` does not move for a TableTheory patch: it still declares
`@theory-cloud/tabletheory-ts` `v7.0.0` as the pinned tarball URL
(`…/releases/download/v7.0.0/theory-cloud-tabletheory-ts-7.0.0.tgz#sha512-0gjZPfhDQ1SSA7Wvam6yucCLJos/XAGB5khyXE74bbrAW4arxSMU+Q3r5mD2FlccnBXvTe1BBhoaQG5yMLu2lw==`),
and the same tag's Go module still requires `github.com/theory-cloud/tabletheory/v7` `v7.0.0`. That is why the
`@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override is load-bearing again for this patch: it lifts the
transitive declaration to the `v7.0.1` release FaceTheory pins directly, so all three lockfiles resolve a single
top-level `7.0.1` node with no second TableTheory copy. `npm ls @theory-cloud/tabletheory-ts --all` reports `7.0.1`
both directly and deduped under `@theory-cloud/apptheory@7.6.0` in `ts/`, and a real `npm ci --ignore-scripts`
validates all three lockfiles against the new tarball integrity. AppTheory `v7.7.0` declares `v7.0.1` directly
(§7.7.0 Patch Compatibility Impact), so that lift is now history and the override no longer changes the resolved
version.

## 7.6.0 / 7.0.0 Compatibility Impact (history)

AppTheory `v7.6.0` is a minor release on the v7 line; TableTheory `v7.0.0` is a **major**. Both releases are immutable,
and they are the releases that move landed. TableTheory's one breaking item is Go-only and does not reach
this repository; the one breaking AppTheory declaration change is in the CDK package's request-metric dimensions, which
FaceTheory does not reference. **No FaceTheory source, test, example or template adaptation was required**, and this
pin move carries no FaceTheory public-API change.

### Declaration-file diff, the surface FaceTheory compiles against

Both published assets were downloaded from their GitHub Releases and verified against the release `SHA256SUMS.txt` /
`tabletheory-SHA256SUMS.txt` before the diff (see §Release Asset SHA-256).

`@theory-cloud/apptheory` `dist` — **no declaration was removed**; every `.d.ts` change is additive:

- `app.d.ts` — `recordRefusal(operation, reason)` on `App` and on the secure facade. A no-op when no metric hook is
  configured, so it cannot change an emitted response.
- `emf.d.ts` — `encodeRefusalMetric`, which bounds the refusal dimension tuple to service/operation/reason.
- `internal/refusal-metric.*` — new module behind that recorder.
- `naming.d.ts` — `HOSTED_NAMESPACE_MAX`, `validateHostedNamespace`, `namespacedContext`, `dashStem`, `pathStem`,
  `hostedPinLead`, `namingScope`, `synthCheck`, `NameEntry`, `DerivedName`, and an optional `hosted` on
  `NamingContext`. The r5 hosted-namespace rule is described below.
- `oauth/provider.d.ts` — `UpstreamFetchTimeoutReporter`, which `AutheoryProvider` now also implements.
- `mcpfacade.d.ts` — doc-only (`route refresh telemetry` comment).

`@theory-cloud/apptheory-cdk` `lib` — `index.d.ts` gains two exports (`./refusal-alarm`, `./web-function`) and loses
nothing. The package's only removed declarations are the three the changelog marks breaking:

- `AppTheoryRequestMetricDimensions.path` -> `route` (the registered route template, or `unmatched`),
- `AppTheoryRequestMetricDimensions.status` -> `status_class` (`1xx`..`5xx`, or `unknown`),
- `AppTheoryRequestMetricDimensions.tenantId` — removed, because the emitted tuple is exactly `service`, `method`,
  `route`, `status_class`, `error_code` and a Metrics Insights `FROM SCHEMA(...)` matches only an exact dimension set.

**No adaptation was needed for that break:** `AppTheoryRequestMetricDimensions`, `AppTheoryFunctionAlarms`, and the
`status_class` label are referenced nowhere in `ts/` or `infra/`. FaceTheory's own `FaceObservabilityHooks` is its own
type and is unrelated. The reference stacks import `AppTheoryResourceNaming`, `AppTheoryBucket`,
`AppTheoryNamingProfile`, `AppTheorySsrSite`, and the naming-context types, none of which changed shape.

### The naming contract's hosted rule does not move a reference name

`physicalResourceName` and `logGroupName` now validate the naming context first, and `namespacedContext()` is true for
a hosted deployment or **any namespace other than the reserved platform one**. Both reference stacks bind
`namespace: 'theorycloud'` in `src/stage-config.ts`, which is the reserved platform namespace, so `namespacedContext()`
is false and every derived name keeps the compatibility form byte for byte. The regenerated snapshots confirm it: the
only property that moved in either template is `Code.S3Key` (the bundled handler hash — see §Infra Lockfile Note).

### TableTheory `v7.0.0`: nothing breaking reaches TypeScript

`docs/migration/v7.md` names one breaking change and it is Go-only: a `time.Time` field named `CreatedAt`/`UpdatedAt`
that carries no timestamp tag is no longer a managed lifecycle timestamp. This repository has no Go module and no Go
model (`git ls-files '*go.mod'` is empty), and the TypeScript runtime never inferred a lifecycle role from a field name
(`roles: ['created_at']` is the opt-in), so the break is unreachable here.

The all-runtimes behaviour change in the same release — `created_at` is written once instead of restamped on every put
— costs the FaceTheory ISR tables nothing. `resolveStoredCreatedAt` returns before issuing any request when the model
declares no `createdAt` role, and both FaceTheory ISR models (`FaceTheoryIsrMeta` and the lease model) declare only
`pk`, `sk` and `ttl` roles, so no ISR write gains a read. The new `assertKnownAttributes` check runs ahead of every put
path; the adapter passes exactly the declared fields (`cacheKey`, `htmlPointer`, `generatedAtMs`, `revalidateSeconds`,
`etag`, the lease trio), so no ISR write is refused.

The declaration surface moved only additively: `index.d.ts` re-exports the new `./atomic.js` (`increment`, `advance`),
`marshal.d.ts` gains `createdAtAttribute`, `applyLifecycleAttributes` and `assertKnownAttributes`, `client.d.ts` gains
`increment`/`advance` on both the model-scoped and name-scoped clients, and `lifecycle.js` is new. The three subpaths
FaceTheory imports — `./facetheory`, `./lease`, `./release-state` — are byte-identical between `v6.5.3` and `v7.0.0`,
and `dist/facetheory-isr.js` is byte-identical too, so the adapter's TypeScript compiles against the same declarations
it did before. At the module level the Go path moves `github.com/theory-cloud/tabletheory/v6` ->
`github.com/theory-cloud/tabletheory/v7` and the tag declares `go 1.27` with `toolchain go1.27.4`.

### One upstream declaration, one pin

`@theory-cloud/apptheory` `v7.6.0` declares `@theory-cloud/tabletheory-ts` `v7.0.0` as the pinned tarball URL
(`…/releases/download/v7.0.0/theory-cloud-tabletheory-ts-7.0.0.tgz#sha512-0gjZPfhDQ1SSA7Wvam6yucCLJos/XAGB5khyXE74bbrAW4arxSMU+Q3r5mD2FlccnBXvTe1BBhoaQG5yMLu2lw==`),
and its `go.mod` requires `github.com/theory-cloud/tabletheory/v7` `v7.0.0`. For that `v7.6.0` / `v7.0.0` move,
FaceTheory's direct dependency, the `@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override, and
AppTheory's own declaration all named one release, so all three lockfiles resolved a single top-level `7.0.0` node with
no second TableTheory copy. The `v7.0.1` patch above is where the pin leads AppTheory's declaration again, and the
override is what keeps the resolution single-path.

### The AWS SDK graph does not move

`@theory-cloud/apptheory` `v7.6.0` keeps the `^3.1177.0` `@aws-sdk/*` floor `v7.5.0` raised, and
`@theory-cloud/tabletheory-ts` keeps the same `^3.1092.0` peers at `v7.0.0` and at the current `v7.0.1` pin. Nothing
required the peer-only
`client-dynamodb`/`client-kms`/`client-sts` and `dynamodb-codec` nodes to move, so they were restored from the prior
lock as §Infra Lockfile Note requires: each lockfile diff is 13 changed lines, all of them `@theory-cloud` pin nodes.

`@theory-cloud/apptheory-cdk` `v7.6.0` keeps its exact `aws-cdk-lib` peer at `2.278.0` (with `constructs ^10.8.1`), so
the bundled toolchain and the §Known Audit Exceptions posture are unchanged; `aws-cdk` (the CLI) stays `2.1149.0`. The
Go floor does not move either: `github.com/theory-cloud/apptheory/v7` at `v7.6.0` declares `go 1.27.4`, exactly what
`.go-version` pins. The local runner follows the tag: `scripts/local/examples-local.json` installs `apptheory-local`
`v7.6.0`.

Both infra snapshots were regenerated and only their `Code.S3Key` values moved, for the reason §Infra Lockfile Note
records: the stacks bundle the pinned `@theory-cloud/apptheory` release, so a changed `dist` and package version are
inside the esbuild output even though the reference handlers never call the changed module.

## 7.5.0 Compatibility Impact (history)

AppTheory `v7.5.0` is a minor release on the v7 line; both release assets are immutable. It was the repository's pin
before the `v7.6.0` / `v7.0.0` move above, and it is retained here as history. The declaration surface FaceTheory
imports did not change. Every other upstream fact that reaches this repository is recorded below; nothing is a hidden
behaviour change.

### Declaration-file diff, `v7.4.0` -> `v7.5.0`

Both published assets were downloaded from their GitHub Releases and verified against the release `SHA256SUMS.txt`
before the diff (see §Release Asset SHA-256).

The runtime package keeps the same file set and the same 77 `.d.ts` files. Exactly **one** declaration differs, and
every other declaration — including `dist/index.d.ts`, `dist/app.d.ts`, `dist/context.d.ts`, `dist/errors.d.ts` and
the whole `/apptheory` adapter — is byte-identical:

- `dist/naming.d.ts`
  - New const `RESOURCE_NAMING_CONTRACT` (`"theorycloud_resource_naming.v0.1"`), `LOG_SOURCE_PREFIX`
    (`"theorycloud"`) and `ROLE_POLICY_MAX` (`10240`).
  - New types `NamingProfile`, `LoggingProfile`, `NamingContext`, `NamingPins` and `ResourceNameKind`.
  - Additive only: `normalizeStage`, `baseName` and `resourceName` keep their signatures.

The published code delta is as narrow as the declaration delta. In the runtime tarball only
`dist/naming.{js,js.map,d.ts,d.ts.map}` and `package.json` differ; every other file in `dist` is byte-identical.
FaceTheory imports `createApp` and `createLambdaFunctionURLStreamingHandler`, the `Context`, `Handler`, `Request` and
`Response` types in the `/apptheory` adapter, and the two test helpers; it has no `naming` import and no naming-contract
reference, so the changed module is unreachable from this repository.

The CDK package now publishes its `.ts` sources beside the jsii output, so the tarball's `.d.ts` count moves from 57 to
66: `lib/keeper-visibility`, `lib/logging`, `lib/naming`, `lib/naming-bucket`, `lib/naming-context`,
`lib/private/logical-name`, `lib/private/refuse-explicit-name` and `lib/private/secure-defaults` are new. Every change
to the two declarations FaceTheory constructs is an **additive optional prop**:

- `lib/ssr-site.d.ts` — `AppTheorySsrSiteProps` gains `namingContext?`, `logicalName?`, `cloudFrontLogFormat?`,
  `minimumProtocolVersion?`, `defaultRootObject?` and the S3 server-access-log props. `AppTheorySsrSiteMode` is
  byte-identical.
- `lib/dynamo-table.d.ts` — `AppTheoryDynamoTableProps` gains `namingContext?`.

Both are opt-in by their own documented default: "with no context the construct synthesizes exactly as before". The
reference stacks pass no naming context, which is why the only synth change is the bundled handler hash (see
§Infra Lockfile Note). AppTheory `v7.5.0`'s resource-naming/logging contract is **not** adopted by this pin move; it is
a separate decision about the reference stacks' bucket and CloudFront logging posture.

### The AWS SDK floor moved

`@theory-cloud/apptheory` `v7.5.0` raises its `@aws-sdk/*` ranges from `^3.1169.0` (and `^3.1164.0` for the newer
`client-ssm`) to a uniform `^3.1177.0`. All three lockfiles resolve the `@aws-sdk/*` family to `3.1177.0`, the newest
release inside that floor, which collapses the nested `@aws-sdk/*` copies the previous floor left behind: `ts/` drops
from 534 to 518 lock entries with nested nodes falling from 63 to 47. That movement is upstream-forced, not a range
refresh this repository chose.

### TableTheory: the pin now agrees with the upstream declaration

`@theory-cloud/apptheory` `v7.5.0` declares `@theory-cloud/tabletheory-ts` `v6.5.3` as a tarball URL
(`…/releases/download/v6.5.3/theory-cloud-tabletheory-ts-6.5.3.tgz#sha512-Up6C1FwuVS5YHl4J1rp3MspC/HXF82eO97DONd4XT9powu97mApBsaPDt4OI9WRvzjsE7PuVuREOjzhL20wmJA==`),

and the same tag's Go module requires `github.com/theory-cloud/tabletheory/v6` `v6.5.3`. FaceTheory pins that same
`v6.5.3` release, so the direct dependency, the `@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override and
AppTheory's own declaration all name one release. The lockfiles therefore carry no second TableTheory copy and no
upstream-declared version string that disagrees with the pin — the "pin leads an agreed declaration" note that applied
to `v7.4.0` is retired. The override is kept anyway: it is what keeps the resolution explicit and single-pathed rather
than incidental.

`@theory-cloud/tabletheory-ts` `v6.5.3` is byte-identical to `v6.5.1` apart from the `version` field in its
`package.json` (and that package's own unpublished `devDependencies` ranges): all 80 `.d.ts` files, every `dist` file
and every other manifest field are unchanged, so the move carries no behaviour change.

### CDK peer, bundled toolchain and the local runner floor

`@theory-cloud/apptheory-cdk` `v7.5.0` raises its exact `aws-cdk-lib` peer from `2.277.0` to `2.278.0` (with
`constructs ^10.8.1` unchanged), so all three manifests and the `@theory-cloud/apptheory-cdk` override move to `2.278.0`.
`aws-cdk` (the CLI) stays `2.1149.0`: it is not a peer of the CDK package, no published `aws-cdk-lib` requires a newer
CLI, and the `3.0.0` line is out of scope here. That peer move carries `aws-cdk-lib`'s own bundled toolchain with it:
`@aws/cloudformation-validate` `1.14.0` -> `1.17.1`, `graceful-fs` `4.2.11` -> `4.2.12`, the new
`@isaacs/nonrecursive-glob-match` `1.1.0`, top-level `@aws-cdk/cloud-assembly-schema` `55.6.0` -> `55.7.0` and
`@aws-cdk/asset-awscli-v1` `2.2.292` -> `2.2.297`; `@aws-cdk/cloud-assembly-api` `2.5.0`, `semver` `7.8.6`,
`jsonschema` `1.5.0`, `brace-expansion` `5.0.13` and `balanced-match` `4.0.4` are unchanged.

The bundled `minimatch` moves from `10.2.6` to `11.0.9`, which meets the removal condition of the scoped supply-chain
exception for `GHSA-g3hv-75wg-m249`; that exception is retired rather than re-granted (see §Known Audit Exceptions).

The Go floor does not move: `github.com/theory-cloud/apptheory/v7` at `v7.5.0` declares `go 1.27.4`, exactly what
`.go-version` already pins, so the local runner install and `verify-go-version-pin.sh` are unaffected.

Both infra snapshots' `Code.S3Key` values changed and both were regenerated. The stacks bundle the pinned
`@theory-cloud/apptheory` release into the Lambda asset, and that package's `dist/index.js` re-exports the naming
module, so a changed `dist/naming.js` and `package.json` version are inside the esbuild output even though the
reference handlers never import it: unreachable at runtime is not absent from the asset. No stack shape, resource or
property moved.

## 7.4.0 Compatibility Impact (history)

AppTheory `v7.4.0` is a minor release on the v7 line; both release assets are immutable. It was the repository's pin
before the `v7.5.0` move above, and it is retained here as history. The declaration surface FaceTheory imports did not
change. Every other upstream fact that
reaches this repository is recorded below; nothing is a hidden behaviour change.

### Declaration-file diff, `v7.3.1` -> `v7.4.0`

Both published assets were downloaded from their GitHub Releases and verified against the release `SHA256SUMS.txt`
before the diff (see §Release Asset SHA-256).

The runtime package keeps the same `dist` declaration-file set: 77 `.d.ts` files in both releases. Exactly **one**
differs, and every other declaration — including `dist/index.d.ts`, `dist/app.d.ts`, `dist/context.d.ts`,
`dist/errors.d.ts` and the whole `/apptheory` adapter — is byte-identical:

- `dist/mcpfacade.d.ts`
  - `FrontDoorVerification.secretValue` becomes optional (`secretValue?: string`); existing call sites still compile.
  - New optional `FrontDoorVerification.secretParameterName?: string`.
  - New type `FrontDoorSecretReader = (parameterName: string) => Promise<string>`.
  - New consts `DEFAULT_FRONT_DOOR_SECRET_TTL_SECONDS` (`300`) and `MAX_FRONT_DOOR_SECRET_TTL_SECONDS` (`3600`).
  - `FacadeConfig` gains optional `frontDoorSecretReader?` and `frontDoorSecretTTLSeconds?`.

The published code delta is as narrow as the declaration delta. In the runtime tarball only
`dist/mcpfacade.{js,js.map,d.ts,d.ts.map}` and `package.json` differ; every other file in `dist` is byte-identical.
FaceTheory imports `createApp`, `createLambdaFunctionURLStreamingHandler`, the `/apptheory` adapter types and the two
test helpers, and has no `mcpfacade`, `FrontDoorVerification` or `FacadeConfig` reference, so the changed declarations
are unreachable from this repository.

The CDK package keeps 57 `.d.ts` files in both releases and exactly **one** differs: `lib/mcp-server.d.ts`, which gains
the optional `secretParameterName` and `secretParameterKmsKey` props, the `AppTheoryMcpFrontDoorHeader` interface and
the `frontDoorOriginHeader` property, and makes `secretValue` optional. Those are additive and again unreachable:
FaceTheory constructs `AppTheorySsrSite`, `AppTheoryDynamoTable` and `AppTheorySsrSiteMode`, whose declarations
(`lib/ssr-site.d.ts`, `lib/dynamo-table.d.ts`) are byte-identical. The remaining `lib/*.js` differences are the jsii
`JSII_RTTI_SYMBOL` version string, and `.jsii` differs only in `version`, `fingerprint`, `jsiiVersion`, `readme`,
`types` (the additive MCP front-door surface) and the `aws-cdk-lib` dependency entry.

### The AWS SDK floor moved

`@theory-cloud/apptheory` `v7.4.0` raises its `@aws-sdk/*` ranges from `^3.1164.0` to `^3.1169.0` and adds a new
dependency, `@aws-sdk/client-ssm` `^3.1164.0`. All three lockfiles resolve the `@aws-sdk/*` family to `3.1171.0`, the
newest release inside that floor, and gain the new `client-ssm` node; the `client-dynamodb`, `client-kms` and
`client-sts` nodes and their `@smithy/*` transitives move with the family. That movement is upstream-forced, not a
range refresh this repository chose.

### TableTheory: the declaration gap is closed, the pin still leads it

`@theory-cloud/apptheory` `v7.4.0` declares `@theory-cloud/tabletheory-ts` `v6.5.0` as a tarball URL
(`…/releases/download/v6.5.0/theory-cloud-tabletheory-ts-6.5.0.tgz#sha512-PJSRT42RXj/woaH6M9Tf3lQj86Q1ky96cBonWaNNRlsuVb7wBYjGePncxbe966LQPVlZSIzc9mCP0lmxsNWMsg==`),
and the same tag's Go module requires `github.com/theory-cloud/tabletheory/v6` `v6.5.0`. The TypeScript package and
the Go module of one AppTheory tag now name the same TableTheory release, which closes the `v7.3.1` gap recorded below.

FaceTheory still pins the newest immutable TableTheory release, `v6.5.1`, so the
`@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override stays load-bearing for the resolved version: it
keeps this repository's validated tarball authoritative under `@theory-cloud/apptheory`, and all three lockfiles
resolve a single top-level `6.5.1` node. The upstream-declared `v6.5.0` string stays verbatim inside each
`@theory-cloud/apptheory` package node — that is AppTheory's published manifest, not a FaceTheory pin, and it is not
editable. The `ts`, `ts-pack` and `examples-local` records prove the combination.

`@theory-cloud/tabletheory-ts` `v6.5.1` is byte-identical to `v6.4.1` apart from the `version` field in its
`package.json`: all 80 `.d.ts` files and the rest of `dist` are unchanged, so the move carries no behaviour change.

### CDK peer and the local runner floor

`@theory-cloud/apptheory-cdk` `v7.4.0` raises its exact `aws-cdk-lib` peer from `2.275.0` to `2.277.0` (with
`constructs ^10.8.1`), so all three manifests and the `@theory-cloud/apptheory-cdk` override move to `2.277.0`. That
peer move carries `aws-cdk-lib`'s own bundled toolchain with it: `@aws-cdk/cloud-assembly-schema` `55.6.0`,
`@aws/cloudformation-validate` `1.14.0`, `semver` `7.8.6` and the bundled `brace-expansion` `5.0.13`. The bundled
`minimatch` stays `10.2.6`, so the scoped supply-chain exception for `GHSA-g3hv-75wg-m249` applied unchanged at that
pin (it is retired today — see §Known Audit Exceptions).

The Go floor does not move: `github.com/theory-cloud/apptheory/v7` at `v7.4.0` declares `go 1.27.4`, exactly what
`.go-version` already pins, so the local runner install and `verify-go-version-pin.sh` are unaffected.

Both infra snapshots' `Code.S3Key` values changed and both were regenerated. The stacks bundle the pinned
`@theory-cloud/apptheory` release into the Lambda asset, and that package's `dist/index.js` re-exports the MCP and OAuth
modules, so a changed `dist/mcpfacade.js` and `package.json` version are inside the esbuild output even though the
reference handlers never call them: unreachable at runtime is not absent from the asset. No stack shape, resource or
property moved.

## 7.3.1 Compatibility Impact (history)

AppTheory `v7.3.1` is a minor release on the v7 line, and both release assets are immutable. The
declaration-file surface FaceTheory imports is unchanged: `createApp`,
`createLambdaFunctionURLStreamingHandler`, the `/apptheory` adapter types and the two test helpers are
byte-identical to `v7.1.0`. `@theory-cloud/apptheory-cdk` `v7.3.1` keeps the same exact
`aws-cdk-lib@2.275.0` peer (with `constructs ^10.8.1`), so the CDK package versions stay pinned where
they are. The bundled handler asset still moves: the reference stacks bundle `@theory-cloud/apptheory`
into the Lambda asset, and `dist/index.js` re-exports the MCP and OAuth modules, so published code the
reference handlers never call is still inside the bundle — unreachable at runtime is not absent from the
asset. The `v7.3.1` module changes and the `@aws-sdk/*` floor that release raises therefore produce a
different esbuild output. Both snapshots' `Code.S3Key` values changed and both were regenerated.

Two upstream facts matter for this repository:

- **The AWS SDK floor moved.** `@theory-cloud/apptheory` `v7.3.1` raises its `@aws-sdk/*` ranges from
  `^3.1156.0` to `^3.1164.0`, so the three lockfiles now resolve `@aws-sdk/*` and a few `@smithy/*`
  transitives to the newest in-range releases. That movement is upstream-forced, not a range refresh
  this repository chose.
- **TableTheory is still pinned transitively at `v6.3.0`.** `@theory-cloud/apptheory` `v7.3.1`
  declares `@theory-cloud/tabletheory-ts` `v6.3.0` as a tarball URL, while the same release's Go
  module requires TableTheory `v6.4.1`. This is an upstream declaration gap: the TypeScript package
  and the Go module of one AppTheory tag name different TableTheory releases. FaceTheory keeps its
  direct dependency at the resolved `v6.4.1` tag, keeps the
  `@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override pointing at that same `v6.4.1`
  tarball, and proves the combination in the `ts`, `ts-pack` and `examples-local` evidence records. No
  other workaround is applied.

Adopting `v7.3.1` also moves the local runner floor: `github.com/theory-cloud/apptheory/v7` at
`v7.3.1` declares `go 1.27.4`, so `.go-version` moves with it and the runner install is verified
against the tag the manifest names.

## 7.1.0 Compatibility Impact (history)

AppTheory `v7.1.0` is a minor release on the v7 line. Its generated changelog carries one commit marked breaking,
`1165d66f feat(mcpfacade)!: serve refresh reuse instead of revoking the family`, but AppTheory's `UPGRADING.md`
("v7.x line", 7.1.0) and `docs/release-notes-corrections.md` record the intended classification as a minor: the commit
is not in `v7.0.0` or any earlier tag, and no released consumer depended on the old revocation-on-reuse behaviour. The
behavior change is confined to the MCP auth facade: a rotated-away refresh handle presented after its grace window is
served by rotating the family's live head instead of revoking the family. No configuration key is removed.

FaceTheory has no `mcpfacade` reference. A case-insensitive search of `ts/`, `infra/`, `scripts/`, `docs/` and
`gov-infra/` finds only the sentence in this file that asserts its absence, and the repository has no `go.mod` and no
first-party `*.go` source. The X5 change is therefore unreachable from FaceTheory, and no consumer action is required.

FaceTheory's AppTheory imports are exactly:

- `createApp` and `createLambdaFunctionURLStreamingHandler` (the reference handlers and `create` templates);
- the `Context`, `Handler`, `Request` and `Response` types in the `/apptheory` adapter;
- the test helpers `buildLambdaFunctionURLRequest` and `createTestEnv`;
- `AppTheorySsrSite`, `AppTheoryDynamoTable` and `AppTheorySsrSiteMode` in the two infra stacks and the create template.

### Type-declaration diff, `v7.0.0` -> `v7.1.0`

Both published assets were downloaded from their GitHub Releases and verified against the release `SHA256SUMS.txt`
before the diff. The runtime package keeps the same `dist` declaration-file set. Exactly three `.d.ts` files changed;
every other declaration, including `dist/index.d.ts`, `dist/app.d.ts`, `dist/context.d.ts` and `dist/errors.d.ts`, is
byte-identical. Every change is additive:

- `dist/mcpfacade.d.ts`
  - `FacadeConfig` gains optional `refusalHook?: RefusalHook`.
  - New const `ROUTE_REFRESH_OUTCOME_ROTATED_FROM_HEAD` (`"rotated_from_head"`).
  - New consts `ROUTE_REFRESH_REASON_STALE_PREDECESSOR` (`"stale_predecessor"`),
    `ROUTE_REFRESH_REASON_FAMILY_HEAD_ABSENT` (`"family_head_absent"`) and
    `ROUTE_REFRESH_REASON_LEGACY_LINEAGE_ADOPTED` (`"legacy_lineage_adopted"`).
  - Comment-only update to `ROUTE_REFRESH_REASON_ALREADY_SERVED`.
- `dist/oauth/index.d.ts`
  - `RequireBearerTokenOptions` gains optional `refusalHook?: RefusalHook`.
  - New types `RefusalClass`, `RefusalEvent` and `RefusalHook`.
  - New consts `REFUSAL_REASON_UNCLASSIFIED`, `REFUSAL_REASON_MISSING_CREDENTIAL`,
    `REFUSAL_REASON_INVALID_CREDENTIAL`, `REFUSAL_REASON_EXPIRED_CREDENTIAL`, `REFUSAL_REASON_AUDIENCE_MISMATCH` and
    `REFUSAL_REASON_INSUFFICIENT_SCOPE`.
- `dist/oauth/store.d.ts`
  - `RouteRefreshBrokerRecord` gains optional `graceAccessTokenExpiresAt?: Date`.
  - `RouteRefreshFamilyRotation` gains optional `graceAccessTokenExpiresAt?: Date`.

FaceTheory imports none of the changed names. `createApp`, `createLambdaFunctionURLStreamingHandler`, the four
adapter types and the two test helpers are unchanged in `v7.1.0`.

The CDK package's type surface is unchanged: every `.d.ts` file is byte-identical between `v7.0.0` and `v7.1.0`. The
published CDK tarball contains 57 `lib/*.js` files: the 46 that carry the jsii `JSII_RTTI_SYMBOL` differ only in that
version string, and the other 11 are byte-identical; `.jsii` differs only in `version` and `fingerprint`.
`@theory-cloud/apptheory-cdk` `v7.1.0` declares the same exact `aws-cdk-lib@2.275.0` peer (with
`constructs ^10.8.1`) that the manifests already pin, and the three CDK symbols FaceTheory constructs are unchanged.

The Go `apptheory-local` runner is not part of the TypeScript declarations and moved on the same tag: it added TLS,
mail, shared-IAM and port-pin surfaces, models a narrow local IAM plane, and now enforces `AWS_IAM` on Function URLs.
Its public-surface order also changed: the Function URL takes the `--port-base` port and CloudFront the next one. Nothing
in a deployed stack changes. FaceTheory's harness sends viewer requests to the CloudFront listener the runner reports
and the gateway signs the origin request locally.

### TableTheory and CDK pins are unchanged

AppTheory `v7.1.0` still declares `@theory-cloud/tabletheory-ts` `v6.3.0` at the same pinned tarball URL and with the
same integrity (`…/releases/download/v6.3.0/theory-cloud-tabletheory-ts-6.3.0.tgz#sha512-ji8q/RXu6V8UKfRozQnqotPEm6O5nY3Ikg6TJcK1dzVemU+flclZUFGOUvlOU4a8ztGbOKmQ/DA3wJeu6pMDdA==`).
FaceTheory keeps its TableTheory pin and the `@theory-cloud/apptheory` -> `@theory-cloud/tabletheory-ts` override at
`v6.3.0`, so the direct dependency and AppTheory's transitive requirement resolve to one deduped `6.3.0` copy.
Adopting TableTheory `6.4.0` is not part of this move. `aws-cdk-lib` stays `2.275.0`.

### Retained `v7.0.0` baseline (history)

The `v7.0.0` major moved the Go module path to `github.com/theory-cloud/apptheory/v7` and shipped thirteen breaking
commits in the 2026-10-30 security wave. That analysis is retained because it explains why the v7 line is safe for this
repository; the current pin is `v7.7.0`. Each v7 break remains unreachable from FaceTheory:

- **Go `/v7` module path** — no Go code or module in this repo.
- **CDK MCP front door `LOCKED`/`DISABLED` enforcement** — no `AppTheoryMcpServer`, `McpServer` or `mcpfacade` reference
  exists in `ts/` or `infra/`.
- **CDK explicit-route authorizer validation** — FaceTheory builds no `HttpApi` and registers no explicit routes;
  `AppTheorySsrSite` creates a Function URL, S3 origins and a CloudFront distribution.
- **MCP session/stream bounds, MicroVM ownership and registry clocks, transactional OAuth refresh** — none of those
  modules is imported; the reference handlers wire `createApp` and the streaming handler only.
- **Lambda@Edge challenge-restoration handler is asynchronous** — FaceTheory constructs no challenge-restoration
  function.
- **Object store S3 `Get` typed not-found** — FaceTheory's S3 HTML store is its own `S3HtmlStore` over
  `@aws-sdk/client-s3`, not AppTheory's object store.
- **`*Strict` registrars un-deprecated** — additive posture change on a surface FaceTheory does not use.

### Consumer note

No FaceTheory API, type, default or documented behaviour changes. A consumer installing `@theory-cloud/facetheory` is
unaffected: `@theory-cloud/apptheory` is a FaceTheory devDependency, and the adapter subpath continues to require the
consumer's own AppTheory install. Newly generated starters pick up the pinned tarball recorded in
`ts/package.json`. The pin move is a `build(deps)` compatibility update, not a breaking change for FaceTheory consumers.

Retained history lives in `CHANGELOG.md`; this file records only the current pin set.

Treat future upstream pin moves as dependency compatibility fixes, not release-process bookkeeping. FaceTheory consumers
install immutable GitHub Release tarballs, so a changed upstream baseline needs a normal RC for review before stable
promotion.

## Release Watchpoint

A `staging` -> `premain` PR is always RC intent. If upstream pin maintenance reaches `staging` without a
release-please-eligible `feat:`, `fix:`, or `perf:` commit, `scripts/verify-release-readiness.sh origin/premain
origin/staging prerelease` must fail rather than silently letting Release Please skip the RC. Do not recover with
manual tags, manual GitHub Releases, or `Release-As` footers; land a small, truthful compatibility change on `staging`
and keep the single release lane intact.

The one exception is a follow-up promotion into a release that is already pending. When the promotion range itself
carries no `feat:`, `fix:`, or `perf:` commit — typically a test, CI, or gate repair that the open RC pull request
needs — the verifier asks whether the release being prepared has user-facing content, not whether this range does. It
resolves the newest stable release tag reachable from `origin/premain` (`vX.Y.Z`; prerelease tags such as `vX.Y.Z-rc`
are excluded) and inspects `<tag>..origin/premain`. If that range holds at least one release-please-eligible commit,
the promotion passes with `prerelease-readiness: OK (follow-up to the pending release since <tag>: <n> user-facing
commits already on origin/premain)` and lists the commits it counted; the RC pull request already open is what ships.
Anything else keeps the strict failure and its message unchanged: no reachable stable tag, no user-facing commit
between the tag and `origin/premain`, or an empty range. The rule is `prerelease`-only: the `release`
(`origin/main..HEAD`) and `staging` (`origin/staging..HEAD`) contexts still require the range itself to carry the
release commit, and the release-sync fast path is unaffected.

## Release Asset SHA-256

Each hash below is the SHA-256 of the downloaded GitHub Release asset, cross-checked against the release's published
AppTheory `SHA256SUMS.txt` (runtime + CDK) and TableTheory `tabletheory-SHA256SUMS.txt` (all matched; a mismatch is a
release-asset integrity stop condition).

The current pins — AppTheory `v7.12.1` runtime (604213 bytes), AppTheory `v7.12.1` CDK (1097482 bytes) and
TableTheory `v7.2.4` (237541 bytes). Each SHA-256 also equals the `digest` GitHub reports for the immutable release
asset, and the AppTheory `SHA256SUMS.txt` the sums come from is itself 592 bytes, SHA-256
`fee6e8a2043d68d35ad86063a751efffccc4371ba74bb37868d52171b650d400` (the TableTheory
`tabletheory-SHA256SUMS.txt` it is cross-checked against is 664 bytes, SHA-256
`8e7a8cd5bcdae02f021c860bb91ee4d4bed0fb7d925b353dbdd135bf32877223`):

- AppTheory runtime tarball: `68c0fda3d4f59529fd66e27f0c86bbb7bf6a231ede5bf088e1859ad1d8b8c089`
- AppTheory CDK tarball: `1dbfbd23ea11f159f949ba9ee656182703a5c5391ee9876e0813dafbb3d5755e`
- TableTheory TypeScript tarball: `c18089a845b5cbc2846cdf5c1874d211c7402c528ffffefeeb879c1c1fd2cf81`

The matching SHA-512 lockfile integrities, each re-computed from the downloaded tarball as well as read from the
lockfiles, are `sha512-ufIv9m1cRTCvOWLlJfvdT3Hzvwsld6KyqNoorxzPG9EAGVZnnBW1ZXpi8SghQv1ohVltX3gZzirtIVeE7TQpeA==`
(runtime), `sha512-VrooHFS/DD78m2GKXp51k3QvBNTTWOsJc4RZ2pwJhDuwC2PHtOtdCwdL0hCOJwOf7Ao2GhUl7AoysuBZgI4lgw==` (CDK)
and `sha512-o3R4gnnsbGaSosGG6cF7NcLJUOKEMjt/xQk+8QBBzUAj2wPdMDgme+B9vs2gks/tgqU16E94IV5m82MFkjmVMg==`
(TableTheory). All three match byte-for-byte in `ts/package-lock.json`, `infra/apptheory-ssr-site/package-lock.json`
and `infra/apptheory-ssg-isr-site/package-lock.json`. The runtime's own declaration of TableTheory carries that same
`sha512-o3R4gnns…` value, which is why the mirror and the pin agree.

The `aws-cdk-lib` pin is a registry package rather than a release asset, so its integrity is the registry's
`dist.integrity` for the version, re-computed from the downloaded tarball on 2026-12-13:
`sha512-beYzen9rzw7GAtLypYJAC3jEGlH9jLtI0bx/dHt2EP74nZhvd3dJGSsUGSfxYRPzMo1ZngxMQKQEd/7/opUDNg==`
(`39664505` bytes, SHA-256 `cf72720f30a837c4b0ab5ca59ca36ca7157dc6ecf9d8ad9c2d6c1538346559ca`).

The previous pins, kept for reference: AppTheory `v7.12.0` runtime
`8a97b5621f41b41eb4083cec2cc51db1e149fadc517ce6a2e60849e4326721be` (604069 bytes) and AppTheory `v7.12.0` CDK
`39e7658fcf6909d9539bdf7e418563a18a9c428ff720d46a9225ac5e95b1d9a3` (1097125 bytes), whose SHA-512 integrities were
`sha512-La75K2vb…` and `sha512-FUvbkYQF…`; before them, AppTheory `v7.11.0` runtime
`d7b8986c81f6f8105ed3d9a29cdfbf88139c86278c311aa493ebcbf31a3c06ca`, AppTheory `v7.11.0` CDK
`790942511ad0438005d732f7b0bcb433da00c504c260e9a5912070824c19cd5c`, TableTheory `v7.2.2`
`4cbc90a5117e98736f9df1c5c48e0a35a6353dad71949c6600e41259ee729c5a`, and — before that — AppTheory `v7.8.0` runtime
`d7eb6d95936526f271cc347d5cbdcf8a8e5e44b177633bc97ec5f2fc4f17b12a`, AppTheory `v7.9.0` CDK
`582b801c8a10dcf332bc7a34ade44fb55a0dfa7b636d903e49cb8063f14012d2`, TableTheory `v7.2.0`
`3488e888defe58541950f2d10be8d92762152185ad3b1a0a98678cd14f9fc9f9`, and — before that — AppTheory `v7.8.0` CDK
`35ef52a7513a5428ad289d9c3a266b12a2de99f77462dc118549ffeeb83f2cb3`, TableTheory `v7.1.0`
`583e57427014228c2da2c9decb9101af3721da36358eb88304e1f6bfc330efd0`, AppTheory `v7.7.0` runtime
`ae92bd62a75c1174eec22253028297d502330b398080a022af99dff83eb81563`, that release's CDK
`c3176bd1e7bc7e66ff5a7d95eda2ea3644aeceffd20523217f83acd1e80b2c7f`, and TableTheory `v7.0.1`
`83135c716834e50d5c98d27f9c599f48842e69393e6daec95332ea5e0fbd18fd`.

## Known Audit Exceptions

The gov-infra supply-chain allowlist (`gov-infra/planning/facetheory-supply-chain-allowlist.txt`) is the only place an
`npm audit` finding may be allowed, and `scripts/verify-npm-audit.sh` requires a clean audit in `ts`,
`infra/apptheory-ssr-site`, and `infra/apptheory-ssg-isr-site` otherwise. A scoped exception entry names an exact
advisory set, package, installed version, node path, project list, and UTC expiry; the gate fails on anything outside
those gates and ignores the entry once it expires. A parent package that npm reports only because an allowed dependency
is vulnerable (an entry whose `via` lists dependency names rather than advisories) inherits the allowance only when
every dependency it names is itself allowed and it carries no advisory of its own. An expired entry is ignored by the
verifier, so it is deleted in the change that records its retirement: an inert line in the allowlist still reads as
live cover to the next reviewer.

### Active exceptions

Two, both at copies bundled inside the AWS-published `aws-cdk-lib@2.279.0` tarball: the bundled `minimatch` entry
operator-ruled 2026-12-30 (wave P-THE-129 security folding, SEC-2 bundled minimatch, Option A) and amended
2026-12-31, and the bundled `@isaacs/nonrecursive-glob-match` entry operator-ruled 2026-12-31 ("if we cannot resolve a
vulnerability because of AWS bundling we make an exception", Dependabot-134 follow-up, SEC-1) under the standing
2026-10-03 bundled-dependency rule:

- **bundled `minimatch` 11.0.12 in `aws-cdk-lib@2.279.0`** — the three advisories `npm audit` reports on that copy:
  `GHSA-p9q2-3w37-w9wr` (`CVE-2026-162207`, "Superlinear Compile-Time CPU DoS in mergeRows via Repeated `#mergeKeys`
  Recomputation", affected range `>= 11.0.0, < 11.0.25`, first patched `11.0.25`), plus the two published 2026-12-31,
  `GHSA-69rp-mmxg-f33g` (`CVE-2026-162208`, "minimatch: DFA cache eviction bypass causes excessive memory retention in
  minimatch with fixed patterns", minimatch `>= 11.0.0, <= 11.0.22`) and `GHSA-x3pc-7mcg-p4r2` (`CVE-2026-162209`,
  "minimatch cache weight ignores optimizationLevel:2 row expansion, retaining about 50 MB per 144-byte pattern and
  exhausting the Node.js heap", minimatch `>= 11.0.8, < 11.0.14`) — at
  `nodes=node_modules/aws-cdk-lib/node_modules/minimatch`,
  `projects=ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site`, `expires=2027-01-06`. The copy ships *inside*
  the AWS-published `aws-cdk-lib` tarball, so no override and no `npm update` reaches it; `aws-cdk-lib` `2.279.0` is the
  exact peer `@theory-cloud/apptheory-cdk` `v7.12.1` declares, and the newest published `aws-cdk-lib` (`2.280.1`)
  bundles `11.0.22`, still affected, so `npm audit` reports "No fix available". That is the bundled-dependency rule the
  2026-10-03 ruling set, taken again on its own evidence. The line's `ids=` grew from one advisory to three on
  2026-12-31 and nothing else about it moved: `npm audit` groups every advisory it finds on that copy into one
  `minimatch` finding, whose `via` now carries all three, and `scripts/verify-npm-audit.sh` requires the entry that
  covers a node to list every advisory in that node's `via` — a line naming one of the three would cover nothing and
  the gate would fail closed on the node.
- **bundled `@isaacs/nonrecursive-glob-match` 1.1.0 in `aws-cdk-lib@2.279.0`** — `GHSA-69rp-mmxg-f33g`
  (`CVE-2026-162208`, affected range `>= 1.0.1, <= 1.1.10`), at
  `nodes=node_modules/aws-cdk-lib/node_modules/@isaacs/nonrecursive-glob-match`,
  `projects=ts,infra/apptheory-ssr-site,infra/apptheory-ssg-isr-site`, `expires=2027-01-06`. Same reason: the copy is
  bundled (`inBundle: true`, no `resolved` URL in every audited lockfile), so it moves only when AWS publishes an
  `aws-cdk-lib` that bundles a different one. `ts/` also resolves a **non-bundled** `@isaacs/nonrecursive-glob-match`
  `1.1.14` through this branch's `glob` `15.0.14` override; that copy is outside the affected range and is not named by
  the entry, so a regression on it fails the gate.

The scope is deliberately not a blanket one, and the gate proves it on every run: each entry names its advisory set,
package, one installed version, one node path and the three audited projects. Every non-bundled copy is already
outside every affected range — minimatch `11.0.31` through the `ts/package.json` override, `@isaacs/nonrecursive-glob-match`
`1.1.14` non-bundled — and neither non-bundled node is named by an entry, so a regression there fails the gate; so does
a different version at either bundled node, a copy at another path, an advisory outside the entry's ids, or a fourth
project. `scripts/test-verify-npm-audit.sh` carries a named control for each of those, and both that control and
`ts/test/unit/repro_the_3776_minimatch_cache_poisoning.test.ts` pin both entries byte for byte, so renewing or widening
either is a decision rather than an edit. The findings stay visible: every passing run prints them as `npm-audit: ALLOW
(<project>) minimatch via GHSA-p9q2-3w37-w9wr,GHSA-69rp-mmxg-f33g,GHSA-x3pc-7mcg-p4r2 [scoped exception, expires
2027-01-06]` and `npm-audit: ALLOW (<project>) @isaacs/nonrecursive-glob-match via GHSA-69rp-mmxg-f33g [scoped
exception, expires 2027-01-06]`. Dependabot alerts #120-#122 and the alerts these 2026-12-31 advisories carry stay
open and undismissed — an allowlist entry is not a dismissal, and nothing in this repository closes them.

**Removal condition:** delete the `minimatch` entry when the pinned `aws-cdk-lib` bundles `minimatch` `>= 11.0.25`
(reached through the exact `@theory-cloud/apptheory-cdk` peer pin), and the `@isaacs/nonrecursive-glob-match` entry
when it bundles `@isaacs/nonrecursive-glob-match` `>= 1.1.11`, or when either bundled node path stops appearing in the
audited lockfiles — and before `2027-01-06` if that release lands first. On and after that date the verifier ignores
both lines, `scripts/verify-npm-audit.sh` fails on all three projects again, and the ruling has to be retaken rather
than inherited; §Recently cleared records each retirement and why it was a retirement rather than a renewal.

Nothing else is allowed. Apart from these two entries the allowlist carries only the form documentation, the retirement
notes and the operator rulings they come from, and anything the gate reports fails closed on its own evidence.

### Non-bundled remediation

Non-bundled copies are not eligible for an exception and are resolved by upgrade instead. The same advisory batch
(2026-10-30) also published `GHSA-3g3m-2fjr-6pw4` against `glob` (patched `14.0.2`). A later advisory batch moved both
overrides to the patched releases: `ts/package.json` overrides `minimatch` to `11.0.12` (`GHSA-3924-r96c-gp9w` affects
`11.0.6`-`11.0.9`, first patched `11.0.10`, and `11.0.12` is the newest published release) and `glob` to `14.0.8`
(`GHSA-qxr8-q827-836c` and `GHSA-c6wh-w8c3-cv3g` affect `<= 14.0.5`), and `ts/package-lock.json` resolves every
non-bundled `minimatch` to `11.0.12` and `glob` to `14.0.8`. The same refresh
resolves `cross-spawn` to `7.1.2` (`GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh` and `GHSA-w3gc-668g-rf8f`; every copy
below `7.1.1` is affected) and `@typescript-eslint/*` to `8.74.0` inside the existing ranges, which also clears the
`eslint`, `@eslint/config-array`, `c8` and `test-exclude` entries npm reports only because one of their dependencies
was vulnerable.

One bundled node was **not** cleared by that refresh, and it is the reason this section carried an exception at all.
`aws-cdk-lib` `2.278.0` shipped `node_modules/aws-cdk-lib/node_modules/minimatch` `11.0.9` inside its own published
tarball, so `GHSA-3924-r96c-gp9w` applied to that copy in all three audited projects. `2.278.0` was the exact peer
`@theory-cloud/apptheory-cdk` declared at the time and npm overrides do not reach bundled content, so the copy could
not be upgraded from this repository; an operator ruled a scoped, self-expiring exception for exactly this advisory,
package, version and node path on 2026-12-06, expiring 2026-12-14. It was **deleted on 2026-12-13**, before that date,
when the AppTheory `@theory-cloud/apptheory-cdk` `v7.9.0` pin move took `aws-cdk-lib` to `2.279.0`; §Resolved
2026-12-13 records what that release bundles and what was measured. No entry replaced it.

#### Rechecked 2026-12-09: the fixed release is published, the bundled copy still cannot move

`minimatch` `11.0.10` (2026-11-30), `11.0.11` (2026-12-07) and `11.0.12` (2026-12-08) are published, and
`ts/` now resolves its own copy to `11.0.12`. That does not reach the bundled node, and the reason is a property of
npm rather than of this repository:

- `aws-cdk-lib` `2.278.0` (published 2026-11-20, still the newest on the registry and the newest
  `aws/aws-cdk` release) lists `minimatch` in `bundleDependencies` and ships `11.0.9` inside the tarball. It was
  published eleven days before the first fixed release existed, so no repack could contain one.
- A `minimatch` `overrides` entry — project-wide, or nested under `aws-cdk-lib` for both `aws-cdk-lib` `2.278.0`
  and a direct `minimatch` dependency — leaves the nested copy at `11.0.9`; the installed file comes out of the
  tarball. That was measured in a scratch project against the real `aws-cdk-lib` `2.278.0`, twice, with two
  override shapes.
- The only copy that can move is the one no project uses at runtime: the non-bundled `node_modules/minimatch`.

So the three audited lockfiles cannot be moved to the fixed release together: `ts/package-lock.json` moves its
non-bundled copy, and the two `infra/` lockfiles have no non-bundled copy at all — their only `minimatch` is the
bundled node. Closing Dependabot alerts #117-#119 through dependency state therefore needs an `aws-cdk-lib` release
that bundles `>= 11.0.10`; until one exists the scoped exception is the only cover, and it is not extended.

`ts/test/unit/repro_the_3776_minimatch_cache_poisoning.test.ts` makes that state executable: it asserts the repository
copy is on the fixed release and that own `__proto__` options cannot alter a later default match (with an ordinary
matching control beside it), documents the same poisoning on the bundled copy, and **fails by name** when the bundled
copy starts resisting it — which is the signal to delete the scoped entry.

#### Resolved 2026-12-13: a shipped `aws-cdk-lib` bundles the fixed release, so the exception is retired

`aws-cdk-lib` `2.279.0` (published 2026-12-11) bundles `minimatch` **`11.0.12`** and `brace-expansion` **`5.1.4`** at
`node_modules/aws-cdk-lib/node_modules/`. Both were read out of the registry tarball itself and then confirmed against
the installed tree in all three audited projects, and `2.278.0` was re-read the same way to confirm it bundles
`11.0.9`. `2.279.0` is the exact peer `@theory-cloud/apptheory-cdk` `v7.11.0` declares, so the copy that could not be
reached from here is now the fixed one.

The removal condition the entry recorded is therefore met, and the entry was deleted rather than extended: see
§Active exceptions and §Recently cleared. The three Dependabot alerts (#117-#119) close by dependency state;
they are not dismissed, and no entry covers this advisory any more, so a return of an affected `minimatch` at any node
fails the gate. (The one entry §Active exceptions now lists covers a later advisory, `GHSA-p9q2-3w37-w9wr`, at the same
bundled node; a return of `GHSA-3924-r96c-gp9w` is still refused.)

`ts/test/unit/repro_the_3776_minimatch_cache_poisoning.test.ts` is the executable record of both halves. It asserts
the repository copy and the bundled copy are each on the fixed release and resist cache poisoning in both directions
(the bundled half used to assert the poisoning and fail by name once the copy was fixed — that failure is what
prompted this retirement), and it fails by name if an entry for `GHSA-3924-r96c-gp9w` is restored to the allowlist. It
used to refuse any scoped exception naming `package=minimatch` at all; a different advisory at the same bundled node is
covered again under the 2026-12-30 ruling, so that refusal is now a byte-for-byte pin on the one ruled entry — any
renewal, widening or second minimatch cover still fails there by name. `scripts/test-verify-npm-audit.sh` carries the gate-level control:
it copies the repository's real allowlist into a scratch root, feeds the gate the finding shape an affected bundled
copy produces, and requires the refusal (and fails if the old entry comes back with a live expiry, because then the
gate would start passing). Both were run with the entry restored as a live entry to prove the refusals bite, then
re-run without it to prove the gate passes.

### Recently cleared

- **bundled `minimatch` 11.0.9 in `aws-cdk-lib@2.278.0`** — `GHSA-3924-r96c-gp9w` (prototype-key bypass of the shared
  matcher cache, affected range `>=11.0.6 <=11.0.9`). The exception existed because the copy at
  `node_modules/aws-cdk-lib/node_modules/minimatch` ships inside the AWS-published `aws-cdk-lib` tarball, so no
  override or `npm update` reaches it, and because `2.278.0` was the exact peer the CDK package declared. The
  documented removal condition ("delete this entry when the shipped aws-cdk-lib bundles minimatch 11.0.10 or later")
  is met: the `@theory-cloud/apptheory-cdk` `v7.9.0` pin move raises that peer to `2.279.0`, which bundles
  `minimatch@11.0.12` in all three audited projects. The scoped allowlist entry was deleted on 2026-12-13, three days
  before its 2026-12-14 expiry, and `scripts/verify-npm-audit.sh` passes on all three projects with no entry for this
  advisory. Alerts #117-#119 close by dependency state rather than by dismissal.

- **`picomatch` 2.3.2 and 4.0.7 under `ts/`** — `GHSA-fc5q-39xc-vjpf` (ReDoS through single-branch repeated
  extglobs), reported against every `picomatch <= 4.0.7`. The finding was build/lint/test-time only
  (`@rollup/pluginutils` through `rollup-plugin-svelte`, and `vite`/`tinyglobby` are dev dependencies; the published
  package has no runtime dependencies and no infra project resolves `picomatch`), and it was covered by two scoped
  entries for exactly the three `ts/` nodes, operator-ruled 2026-11-17. Both entries expired **2026-12-01** and were
  left in place past that date, where the verifier ignores an expired entry: they were inert, and a reader could
  still mistake them for live cover. On 2026-12-08 they were deleted after re-running the gate without them —
  `npm audit --package-lock-only` in `ts` no longer reports `picomatch` at all, so `scripts/verify-npm-audit.sh`
  passes on all three projects with no entry for this advisory. This is a retirement of dead entries, not a
  dismissal or a widening: if the advisory is reported again the gate fails closed, because nothing covers it.

- **bundled `minimatch` 10.2.6 in `aws-cdk-lib@2.277.0`** — `GHSA-g3hv-75wg-m249` (DoS via globparts amplification),
  fixed in `minimatch@11.0.1`. The exception existed because the copy at
  `node_modules/aws-cdk-lib/node_modules/minimatch` ships inside the AWS-published `aws-cdk-lib` tarball and could not
  be upgraded from this repository, and because `2.277.0` was both the newest release and the exact peer that
  `@theory-cloud/apptheory-cdk` `v7.4.0` declared. The AppTheory `v7.5.0` pin move raises that peer to `2.278.0`, which
  bundles `minimatch@11.0.9`; the documented removal condition ("the pinned `aws-cdk-lib` bundles
  `minimatch >= 11.0.1`") is met, so the scoped allowlist entry was removed rather than re-granted and
  `scripts/verify-npm-audit.sh` passes on all three projects with no exception for this advisory.

- **bundled `brace-expansion` 5.0.9** — retired by the AppTheory v6 CDK pin move and kept retired here. The exception's
  documented removal condition ("must be rechecked when `aws-cdk-lib` bundles a fixed `brace-expansion` (>= 5.0.12)") is
  met: `aws-cdk-lib@2.273.0`, the exact peer of `@theory-cloud/apptheory-cdk` `v6.4.0`, bundles `brace-expansion@5.0.12`
  at `node_modules/aws-cdk-lib/node_modules/brace-expansion` in all three projects, and every `aws-cdk-lib` pin since
  `2.277.0` bundles at least `5.0.13` — the current `2.278.0` pin included; the three advisories
  (`GHSA-q2hr-2g5m-vwhr`, `GHSA-qhr7-859c-m2p7`, `GHSA-6j4f-fj2g-mc7p`) are fixed at 5.0.10 / 5.0.11 / 5.0.12. The
  scoped allowlist entry was removed rather than re-granted; it expired 2026-11-02, and removal happened first
  because the condition it named was actually satisfied.
- **top-level `brace-expansion`** — non-bundled dependency paths resolve to fixed `brace-expansion@5.0.12`.

## Infra Lockfile Note

The infra example lockfiles intentionally retain AWS CDK bundled-dependency metadata for
`aws-cdk-lib/node_modules/@aws-cdk/cloud-assembly-api`. Keep those nested `inBundle` entries when regenerating the
locks so `npm ci` can validate the AWS CDK package tree under npm 11.

A `npm install --package-lock-only` run also re-resolves the peer-only `@aws-sdk/client-dynamodb`,
`@aws-sdk/client-kms`, and `@aws-sdk/client-sts` nodes (plus their `@aws-sdk/*` and `@smithy/*` transitives) even
though their peer range did not move. Restore those nodes from the prior lock whenever the new pin does not require
them, so each lockfile diff stays scoped to the `@theory-cloud` pin nodes, then confirm the result with a real
`npm ci`.

`npm install --package-lock-only` is **not** usable for a move that changes `aws-cdk-lib` itself under the committed
`allow-remote=root` policy. That mode cracks a changed bundled-dependency package open through
`build-ideal-tree.js`, which re-parses the registry tarball URL as a remote spec without the
`#isRegistryResolvedTarball` exemption `reify.js` applies, so npm 11.19.0 fails with
`EALLOWREMOTE: Fetching non-root packages of type "remote" have been disabled` even though `aws-cdk-lib` came from the
registry. The three lockfiles for this pin move were therefore regenerated with a real `npm install --ignore-scripts`
and then validated with a real `npm ci --ignore-scripts`. Do not widen `allow-remote` to work around that failure.

AppTheory `v7.5.0` raises the `@aws-sdk/*` floor to `^3.1177.0`, so this pin move does require AWS SDK graph movement:
the only non-`@theory-cloud` nodes that moved are the `@aws-sdk/*` and `@smithy/*` transitives inside that new floor,
which now dedupe to `3.1177.0` instead of the nested per-consumer copies the `^3.1169.0` floor left behind, plus the
peer-only `client-dynamodb`/`client-kms`/`client-sts` copies that move with the family. The CDK `inBundle` entries were
preserved in all three locks, and every lock was validated with a real `npm ci`. The `aws-cdk-lib` peer move to
`2.278.0` moves that package's own bundled toolchain with it (`@aws-cdk/cloud-assembly-schema` `55.7.0`,
`@aws/cloudformation-validate` `1.17.1`, `graceful-fs` `4.2.12`, `minimatch` `11.0.9`, the new
`@isaacs/nonrecursive-glob-match` `1.1.0`, and `@aws-cdk/asset-awscli-v1` `2.2.297`); those nodes are the package's
published dependency tree, not a range refresh.

Both infra snapshots move. The reference handlers import only `createApp` and
`createLambdaFunctionURLStreamingHandler`, and that imported declaration surface is unchanged, but the stacks bundle
the pinned `@theory-cloud/apptheory` release into the Lambda asset. Its `dist/index.js` re-exports the naming module,
so published code the reference handlers never call is still inside the bundle: unreachable at runtime is not
absent from the asset. A pin move that changes that package's published code — as `v7.5.0` does (only
`dist/naming.js` and the package version differ), together with the `@aws-sdk/*` floor it raises — therefore changes
the esbuild output and the handler bundle hash. Both snapshots' `Code.S3Key` values changed and both were regenerated;
no stack shape, resource or property moved. A future pin move must regenerate both snapshots (`npm test` in each
`infra/` project) and commit the refreshed files, and must not assume the hash is stable.

## Install (npm)

```bash
  # AppTheory (TS)
npm install --save-exact \
  https://github.com/theory-cloud/AppTheory/releases/download/v7.12.1/theory-cloud-apptheory-7.12.1.tgz

  # TableTheory (TS)
npm install --save-exact \
  https://github.com/theory-cloud/TableTheory/releases/download/v7.2.4/theory-cloud-tabletheory-ts-7.2.4.tgz

  # AppTheory CDK (only for infra projects)
npm install --save-exact \
  https://github.com/theory-cloud/AppTheory/releases/download/v7.12.1/theory-cloud-apptheory-cdk-7.12.1.tgz

  # aws-cdk-lib: the CDK package's exact peer, from the registry
npm install --save-exact aws-cdk-lib@2.279.0 constructs@10.8.1
```

## package.json Snippet (Pinned)

`ts/package.json` pins these as dev dependencies so FaceTheory development/examples don’t accidentally drift to npm
registry installs:

```json
{
  "devDependencies": {
    "@theory-cloud/apptheory": "https://github.com/theory-cloud/AppTheory/releases/download/v7.12.1/theory-cloud-apptheory-7.12.1.tgz",
    "@theory-cloud/tabletheory-ts": "https://github.com/theory-cloud/TableTheory/releases/download/v7.2.4/theory-cloud-tabletheory-ts-7.2.4.tgz"
  },
  "overrides": {
    "@theory-cloud/apptheory": {
      "@theory-cloud/tabletheory-ts": "https://github.com/theory-cloud/TableTheory/releases/download/v7.2.4/theory-cloud-tabletheory-ts-7.2.4.tgz"
    }
  }
}
```

Note: AppTheory `v7.12.1` declares `@theory-cloud/tabletheory-ts` as the `v7.2.4` tarball — the same release, with the same `sha512-` integrity this file pins — so the declaration mirrored inside `node_modules/@theory-cloud/apptheory` and the pin name one release and each lockfile carries no older TableTheory URL at all. The `overrides` block above stays load-bearing in the other direction: it is what makes a runtime whose own declaration lags the pin unable to install a second, older TableTheory beside the pinned one. §7.12.1 (runtime + CDK) / 7.2.4 Compatibility Impact records the carry-through, and the `ts`, `ts-pack` and `examples-local` records prove the combination.

`facetheory create` and `facetheory doctor` carry no version constants: the create CLI derives the AppTheory, CDK, and
TableTheory tarball URLs from `ts/package.json` at runtime, and the doctor CLI checks the generated project's override
alignment against the tarball it finds there. Both therefore emit and validate exactly the pins above.
