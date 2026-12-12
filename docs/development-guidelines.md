---
title: Development Guidelines
---

# FaceTheory Development Guidelines

This document is contract-only.

## Standards

- Keep canonical user and operator documentation under `docs/` and sanctioned optional subtrees only.
- Ground guidance in current package exports, scripts, tests, and reference stacks.
- Update docs when public runtime behavior changes, especially route contracts, CLI flags, adapter interfaces, cache semantics, or deployment conventions.
- Keep planning, milestone tracking, and internal process notes out of the fixed ingestible surfaces.

## Review Checklist

- `docs/README.md` links every fixed required document.
- Machine-readable files use the required top-level roots: `contract:`, `concepts:`, `patterns:`, and `decisions:`.
- `docs/core-patterns.md` contains both `CORRECT` and `INCORRECT` guidance.
- Example commands are runnable as written.
- Docs do not depend on non-canonical roots such as `docs/development/**`, `docs/planning/**`, `docs/internal/**`, or `docs/archive/**`.

## Example Invariants (`examples-lint`)

The runnable examples are the reference curriculum: patterns that ship there get
copied. FaceTheory enforces the same four example invariants as AppTheory and
TableTheory, plus one of its own:

| Invariant | Rule id | What it refuses |
| --- | --- | --- |
| No unauthenticated mutation | `no-unauthenticated-mutation` | a mutating HTTP method with no authentication check |
| No public test seam | `no-public-test-seam` | a public `/_test`, `/_debug`, or `/_state` route without an environment gate |
| No middleware-skipping route | `no-middleware-skipping-route` | a server that builds a FaceTheory app and then answers requests itself |
| No hardcoded authorized guard | `no-hardcoded-authorized-guard` | `state: 'authorized'` / `ok: true` that no credential acceptance produced |
| No wildcard bind (FaceTheory-local) | `no-wildcard-bind` | an example server that calls `listen(port)` — or binds `'0.0.0.0'`, `'::'`, or an environment-derived host — while advertising `localhost` |

`no-wildcard-bind` is not shared with the sibling frameworks: it exists because
this repository ships runnable example servers, and an example that binds the
wildcard address while telling the reader to open `http://localhost:<port>` is
reachable from every interface on the host. A loopback literal (`'127.0.0.1'`,
`'::1'`, `'[::1]'`, `'localhost'`) is the accepted form, either as the second
argument of `listen(port, host, cb)` or as `host:` inside a `listen({ … })`
options object.

Run it with `make examples-lint` (or `node scripts/examples-lint/lint.mjs`); the
unit suite runs the same rules plus their positive and negative fixtures. An
example that genuinely needs one of these shapes must say why, in the file:

```ts
// examples-lint-allow: <rule-id> - <why this example is the exception>
```

A bare annotation, or a reason shorter than a sentence, does not silence the
rule. The annotation must also be its own line comment in code: the `//` has to
be the first thing on the line, and the line has to begin in code rather than
inside a string, a template literal, a block comment, JSX children, or Svelte
markup. The linter parses the file's lexical state to decide that, so a
documentation template that merely spells the marker — an own-line `//` inside a
multiline template literal, say — is source content, not an exemption. A
suppression is a reviewed exemption, not a substring.

That parse gives every physical line exactly one start state, and it keeps one
for a line a string or template line continuation swallows: a backslash at the
end of a line continues the literal, so the next physical line begins still
inside it, and a `//`-looking line there is literal text. The states are indexed
by physical line, so a continuation that went unrecorded would slide every later
line onto its predecessor's state and read literal text as code — which is why
the self-test asserts the one-state-per-line count directly, over every fixture.
The parse fails closed: a construct it cannot place in code is non-code, so an
ambiguous line can refuse an exemption but never grant one.

`node scripts/examples-lint/lint.mjs --json` lists every honoured exemption
under `annotations`, so a reviewer can audit the live set instead of trusting
that nobody quietly widened it.

## Documentation Expectations

- `docs/getting-started.md` explains setup and first verification with concrete commands.
- `docs/api-reference.md` reflects the current export map and deployment-facing configuration conventions.
- `docs/testing-guide.md` stays aligned with real verification commands and evidence expectations.
- `docs/troubleshooting.md` captures recurring failures with a practical fix and a verification step.
- Documentation updates ship in the same change set as interface or behavior changes whenever possible.

## TheoryCloud shared-subtree rollout prerequisites

- The protected-merge publisher for FaceTheory lives at `.github/workflows/theorycloud-facetheory-subtree-publish.yml`.
- That workflow path is part of the IAM trust contract. Do not rename or move it without coordinating the matching OIDC trust-policy update first.
- Approved merges are enforced by repository protections on `premain` and `main`; the workflow intentionally runs on post-merge `push`, not `pull_request.closed`.
- Stage mapping is fixed: `premain -> lab` and `main -> live`.
- No GitHub repo variables are required for normal publish operation. The workflow binds the stage-scoped publisher roles directly:
  - `premain -> arn:aws:iam::191637461429:role/knowledge-theory-lab-theorycloud-facetheory-publisher`
  - `main -> arn:aws:iam::634809048990:role/knowledge-theory-live-theorycloud-facetheory-publisher`
- The workflow uses a literal `AWS_REGION=us-east-1`.
- The workflow and helper scripts are the source of truth for the FaceTheory shared-subtree path. The generic KnowledgeTheory workflow/template docs are not authoritative here because they still describe the older `<prefix>/docs/` publish shape.
- FaceTheory syncs only `theorycloud/facetheory/` with docs-root-relative content and a subtree `source-manifest.json`; it must never upload `theorycloud/facetheory/docs/...`.
- External rollout prerequisites live outside this repo: KT #12 stage-scoped OIDC roles, S3 permissions restricted to `theorycloud/facetheory/`, and execute-api invoke permissions only for `POST /v1/internal/publish/theorycloud`.
- Before treating the workflow as ready, confirm the protected branches require review, code-owner review, signed commits, and the expected status checks so direct pushes cannot bypass the approved-merge-only contract.
