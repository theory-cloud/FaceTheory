# Execution-attestation closeout (R3-3c)

This page is the closeout record of the execution-attestation trust migration: the
row/finding join, what each row is held by, what the final verification phase
re-ran, and what remains unproven. The mechanism itself is described in
[Execution attestation](/development/execution-attestation/); this page adds no
mechanism of its own.

**Status: verification-only.** The phase that produced this page changed no pinned
verifier, trust-policy, schema, producer, consumer or enforcement-workflow path.
`scripts/gov-attestation/verifier.py` `PINNED_PATHS` is the definition of that
surface, and the phase's own tree is byte-identical to the protected ref across
every path in it — which is also the condition that lets a candidate run be
classified `merge_eligible` rather than review-only.

Nothing on this page authorizes a merge, a deploy or a release. The protected
producer is not a required check, no ruleset names it, and enabling it as an
authority is a separate reviewed step.

## The shape the migration landed

1. **The trust policy is a tracked artifact.** `scripts/gov-attestation/attestation-policy.json`
   names the contract, the schema digest, the protected refs, the producer
   workflow, the consumption event (`pull_request` on `refs/pull/<n>/head`), the
   isolation shape a merge-eligible run must have, the bootstrap window and the
   proof limits.
2. **The producer is protected content.** `.github/workflows/ci.yml#evidence-attestation-protected`
   runs on `pull_request_target`, so its definition comes from the base ref and a
   candidate that adds a job with that name to its own diff changes nothing. It
   was bootstrapped as a non-enforcing producer under pre-adoption governance, and
   only then did the attested-adoption phase land the rest of the rows.
3. **The candidate is named, not materialised as a checkout.** The lane has one
   work tree — the protected ref — names the candidate by commit id, digests the
   candidate's pinned surface with `git cat-file` and exports candidate bytes with
   `git archive` into a workspace it owns. There is no `git worktree`, no clone and
   no second checkout, and no recursive removal.
4. **Eligibility is derived, never requested.** The trust class comes from GitHub's
   record of the run, the pin from git, the exit codes from the execution and the
   source shape from the encoded policy. A candidate that moves a pinned path is
   not a failure; it is review-only, by name and by file.
5. **The consumer is the refusal path.** `scripts/gov-attestation/consumer.py`
   refuses a document that does not bind the observer's head, tree, run, attempt,
   artifact manifest, verifier pin and protected ref, refuses a review-only
   document that claims eligibility, and refuses to answer whether a protected
   workflow exists from the candidate's tree (`--protected-root` is required and
   must not be the candidate).

## Row / finding join

Every row below was re-run in the closeout phase against the accepted base; none
of them was re-implemented. Counts are the counts each suite reports on this tree.

| Row | Finding | Held by | Controls executed here |
| --- | --- | --- | --- |
| 1 | Collector executes untrusted code on steward hosts | `scripts/gov-attestation/isolation.py` + `isolation-profile.json`: no host home, no host socket, ambient credentials passed empty and refused by name, encoded egress (`none` \| `restricted` + named network), `capDrop: ALL`, `no-new-privileges`, in-container sentinels | `test_isolation.py` (114) + `scripts/test-collect-in-container-isolation.sh` (24 cases) |
| 2 | Rubric command pin accepts any `make` invocation | `scripts/check-rubric-contract.py` parses the recorded argv, the Makefile recipe, the job condition and the job's step list and requires the exact reviewed plan | `scripts/verify-ci-rubric-enforced.sh` self-test (173) |
| 3 | False conjunct disables the required evidence gate | Same checker: the condition must *equal* the staging scope under every YAML spelling; conjunct, disjunct, negation and `${{ }}` wrapper are refused by name; FAIL/BLOCKED never becomes eligible | `scripts/verify-ci-rubric-enforced.sh` self-test (173) |
| 4 | PR CI executes mutable AppTheory staging with a candidate-supplied verifier | `ts/package.json` installs the immutable AppTheory release tarballs rather than a branch; `verifier.py` proves verifier ancestry by `git merge-base --is-ancestor` from a named protected ref; the split-root entry point refuses self-verification | `test_split_root.py` (16) + `test_protected_lane.py` (77) |
| 5 | Pages dispatch validates an unrelated tag but deploys the dispatch ref | `scripts/verify-pages-dispatch-ref.sh` binds source identity to the run ref, invoked from the trusted verifier checkout in `pages.yml`; `verify-pages-workflow-order.sh` pins that wiring | `scripts/test-verify-pages-workflow-order.sh` |
| 6 | Release guard accepts conditions that skip review checks | `scripts/verify-release-pr-check-lane.sh` `review_condition_errors` refuses a job condition narrowed by a payload conjunct, a negation or a constant-false, so a context that only reports for one review state cannot satisfy the release ruleset | `verify-release-pr-check-lane.sh --self-test` (run by the rubric) |
| 7 | Unsupported review filter disables the promotion workflow | The same guard holds `.github/workflows/promotion-hygiene.yml`: review activities GitHub never delivers are refused, the base decision is required in the job rather than in the trigger, and a documentary `branches:` list must agree with the served base | `verify-release-pr-check-lane.sh --self-test` |
| 8 | Synchronizer cannot read required check runs | `scripts/sync-release-pr-checks.sh` binds every green context to `app.slug`, a run id at this head, the lane's workflow path, head SHA, conclusion exactly `success` and post-dispatch start; `total_count` required; API failure is `unknown`, never "no run" | `scripts/test-sync-release-pr-checks.sh` (8 cases) |
| 9 | Release-notes allowlist test fails for the wrong reason | `scripts/test-release-workflow-changelog-preservation.sh`: invocation-anchored checks, path presence first, a four-way control block, fixtures split by label | that script, run by the rubric |
| 10 | Generated starters have unsatisfied CDK peer dependency | `ts/src/create-templates/index.ts` declares `aws-cdk-lib` `2.278.0`, `constructs` `10.8.1` and the `apptheory-cdk` override, held by the generator's floor and the test's out-of-floor control | `create-templates-peer-dependencies.test.ts` |
| 11 | Rubric always fails as root | `scripts/verify-materialization-hygiene.sh`: 0 untracked-and-ignored, 1 for a real violation, 2 `BLOCKED` when git cannot answer or cannot be executed; `safe.directory` throughout, so an ordinary non-root run still succeeds | `scripts/test-verify-materialization-hygiene.sh` (9 cases) |

The attestation suites are disjoint from those guards and each reports its own
size: contract 43, consumer 21, isolation 114, split-root 16, runner-kind 40,
protected-producer 77. `scripts/verify-attestation.sh` runs all six and then
asserts that the producer the policy names is declared by this tree and that no
lane script adds a work tree, a clone, a recursive removal or a candidate root.

## What a merge-eligible attestation must satisfy

A candidate run is `merge_eligible` only when all of the following hold, and each
is a refusal with its own name when it does not:

- the trust class is `protected_attestation_workflow`, derived from a run of the
  workflow path the policy names, on a GitHub-hosted fresh container;
- `verification.verified` is `true` and the document binds the exact run, attempt,
  event, head, tree, artifact manifest and verifier checkout;
- the verifier checkout is an ancestor of the protected ref it claims
  (`protected-ref-readback.verifier_checkout_ancestor`);
- the source is a `pull_request` on `refs/pull/<n>/head`, and the document's
  run facts were read back from the run API rather than typed;
- the candidate moves none of `verifier.PINNED_PATHS`;
- the run proved an enforced `network_egress`, with no host home and no host
  socket mounted and no ambient credential.

One prerequisite is outside the tree. GitHub restricts `pull_request_target` on
public repositories by default, so a repository or organization Actions policy has
to allow the event before the protected job can start at all. Until it does, the
event produces a `startup_failure` run with zero jobs and no logs — an unstartable
run, which is reported as such and never mistaken for a pass or for review-only
evidence.

The pending-policy bootstrap is closed on this ref: `attestation-policy.json` is
present, so `--bootstrap-ref` fails rather than returning `BLOCKED`, and `BLOCKED`
was never a pass in any case.

## Dispositions carried forward unchanged

- **CodeQL #41 / #42** (`scripts/local/lib/runtime.mjs`, `js/shell-command-injection-from-environment`
  and `js/indirect-command-line-injection`) are dismissed as false positives. The
  sink is non-shell by construction (`shell: false`), and the discriminating
  control spawns a program path carrying `; touch <sentinel>;` with the sentinel
  still absent. Do not reopen without new evidence.
- **CodeQL #43** (`.github/workflows/ci.yml`, `actions/untrusted-checkout`) is an
  open, reviewed containment exception, not a fix and not a dismissal. The
  producer does fetch the candidate and `git archive` does materialise its bytes
  into a workspace it owns — there is no "no materialisation" claim. What holds is
  narrower and is the property under review: no candidate checkout beside the
  token (no worktree, clone or second checkout), export only into a validated
  owned root outside the host home and the checkout with members written one by
  one so `../..` and symlinks cannot escape, execution only under the containment
  facts above, and judging code read from the protected ref head.
- **ADV-681-R0-1 / ADV-681-R1-3**: the candidate's plain `pull_request` run
  publishes a *skipped* `Evidence attestation (protected)` context. It must not be
  mistaken for the real `pull_request_target` run, and before any ruleset names
  that context string the shadow check has to be dispositioned so a skipped
  plain-event run cannot satisfy it. No ruleset mutation was authorized in this
  phase; the disclosure is preserved here and is required in any enablement review.
- **ADV-681-R0-4 / ADV-681-R1-4**: owned-root hardening remains low, non-blocking
  and open; it is not a demonstrated candidate exploit.
- **ADV-681-R1-1** is a readability residual only.

## What this phase does not prove

- No deployment, customer workload, live GitHub enforcement, cloud configuration
  or red-team result — the same limits the attestation document itself declares.
- The producer's next run is only observable after a candidate is pushed; the
  guards in `test_protected_lane.py` and `verify-ci-trigger-parity.sh` are what
  make a change to the protected job safe between merges and the next run.
- The run/attempt/head/tree readback for a specific pull request lives in that
  pull request's body and in the job summary of the protected run, not in this
  page: a tracked page cannot cite the run of the commit that contains it.
