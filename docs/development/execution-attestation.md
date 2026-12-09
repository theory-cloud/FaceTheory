# Execution attestation (review-only lane)

FaceTheory adopts the Factory contract
`contracts/gov-evidence/execution-attestation/v0.1` for the evidence it binds to
execution. This page describes the mechanism FaceTheory ships, and precisely how
much trust it carries today.

**Status: review-only.** The lane in this repository produces `isolated_local`
evidence and refuses to treat it as merge authority. It is green only while it
reports `merge_eligible: false`. Nothing on this page authorizes a merge, deploy
or release.

## What the lane adds over the verified-once model

[Validation evidence](/development/validation-evidence/) is record-based: a gate
runs locally, the record binds content digests, and CI verifies the record. That
model answers "does this record describe this tree?" It does not answer:

- *which* verifier judged the tree, and whether that verifier came from the tree
  it judged;
- whether the run that produced the evidence was isolated from the steward host;
- what exact run, attempt, head, tree and artifact manifest the evidence binds.

The lane answers the first and third of those with `theorycloud_execution_attestation.v0.1`
documents, and the second with the isolation facts it records for every run. It
does **not** yet answer the question a merge gate needs — "was this attested by a
producer that is itself protected?" — and the consumer refuses that trust class
until such a producer exists.

## Policy and proof come from two trees

`scripts/evidence/verify-split-root.sh` separates the two:

```bash
scripts/evidence/verify-split-root.sh \
  --policy-root .trusted-verifier \
  --candidate-root . \
  --protected-ref refs/heads/staging
```

`--policy-root` supplies the verifier and the gate registry; `--candidate-root`
supplies the records. The script refuses, by name:

| Refusal | Meaning |
| --- | --- |
| `split-root-self` | The same tree on both sides: a verifier cannot judge itself. |
| `split-root-same-head` | Two paths, one commit: the "verifier" is the candidate's own bytes. |
| `split-root-verifier-stale` | The policy verifier predates `--root`, so it would verify its own records while reporting green. |
| `split-root-verifier-not-ancestor` | The verifier checkout is not reachable from the named protected ref. |
| `protected-ref-invalid` | The reference is not a protected branch. |

`scripts/evidence/verify-all.sh` and `scripts/evidence/verify-gate.sh` take
`--root` and `--registry` for exactly this reason, and default to their own
checkout so the ordinary local and CI case is unchanged.

The readback the script prints (and writes with `--out`) is an observation, not a
claim: the verifier checkout, the candidate head and tree, the digests of the
verifier surface on both sides, and the proven ancestry. A candidate that changed
the verifier is visible as `candidate_surface_differs=true`, and the run provably
did not use those bytes.

## The attestation document

`scripts/gov-attestation/` mirrors the accepted reference implementation, so the
two repositories run one primitive rather than two formats:

| File | Role |
| --- | --- |
| `attestation.schema.json` | The contract schema, byte-identical; the policy pins its digest. |
| `attestation-policy.json` | The encoded trust policy: protected refs, producer workflows, isolation modes, freshness, bootstrap, proof limits. |
| `attestation.py` | Offline JSON Schema evaluation (unknown keywords refused), the contract's semantic invariants, credential-shape refusal, binding and freshness. |
| `verifier.py` | Verifier identity and protected-ref ancestry, read from git. |
| `isolation.py` | Fresh workspace, allowlisted environment, sentinel probes, plan validation, digest-bound execution. |
| `producer.py` | The isolated execution producer: runs the plan, writes records, logs, manifest and a review-only attestation. |
| `consumer.py` | The fail-closed consumer: `--require review-only` or `--require merge-eligible`. |
| `plan/review-only.json` | The digest-bound command plan the producer executes. |
| `run-review-only-lane.sh` | Produce and verify, end to end, and print what was bound. |

Controls live beside them (`test_attestation.py`, `test_consumer.py`,
`test_isolation.py`, `test_split_root.py`) and run for real:

```bash
bash scripts/verify-attestation.sh
```

## What "review-only" means here

The producer records the isolation it actually had: a fresh workspace exported
from the committed tree, an allowlisted child environment, no host home and no
container socket handed to the executed command, and the sentinel probe that
observes those facts. It is **not** a kernel sandbox, and `network_egress:
restricted` means the executed plan is offline and its environment carries no
registry, proxy or cloud pointer — not that a firewall is enforced. That is why
the evidence is review-only, why `acceptance.merge_eligible` is `false`, and why
the consumer refuses a merge requirement on it.

A merge-eligible attestation needs `protected_attestation_workflow`, a verifier
checkout from a protected ref with proven ancestry, an independent readback of the
run, attempt, head, tree and artifact manifest, and a verified `pull_request`
source on `refs/pull/<n>/head`. The policy names
`.github/workflows/ci.yml#evidence-attestation-protected` for that producer; no
such job exists in this tree, so the consumer refuses any document claiming the
protected class with `protected-workflow-absent`. That refusal is the honest
state until the producer is enabled.

## The pending-policy bootstrap

`bootstrap` in the policy exists for exactly one window: the pull request that
first lands the trust policy. While the protected ref does not carry
`scripts/gov-attestation/attestation-policy.json`, a caller that asks for merge
eligibility gets `BLOCKED` (`protected-policy-pending`) instead of a pass, and
only when it opts in with `--bootstrap-ref`. `BLOCKED` is a non-zero exit and is
never treated as green. The tolerance closes the moment the protected ref carries
the policy path (`bootstrap-closed`).

## Boundaries

- The lane executes the trust controls, not the repository's gates: `make rubric`
  and the recorded gate records stay the gate path.
- The attestation binds digests and pointers. It carries no bearer material, and
  credential-shaped content is refused; canaries stay synthetic and are used only
  to prove refusal.
- Passing controls prove the document, the refusal paths and the isolation facts
  of the run. They do not prove deployment, customer workloads, live GitHub
  enforcement, cloud configuration or red-team results — the document says so in
  `proof.does_not_prove`.
