# Execution attestation (isolated execution and protected producer)

> **Superseded (2026-12-12): the lane this page describes was removed.**
>
> FaceTheory no longer ships an execution-attestation lane: the
> `pull_request_target` trigger, the `evidence-attestation-review-only` and
> `evidence-attestation-protected` jobs, `scripts/gov-attestation/` and
> `scripts/verify-attestation.sh` are gone, and
> `scripts/verify-ci-trigger-parity.sh` now refuses a `pull_request_target`
> trigger or any job naming that event.
>
> The removal follows the operator ruling of 2026-12-11 — "1 remove it for
> consistency" — because every other Theory Cloud repository runs its checks on
> `pull_request` alone. The lane's one input that *was* load-bearing for evidence
> verification did not go with it: `isolation.py` now lives in
> `scripts/evidence/`, where `container_readback.py` and
> `collect-in-container.sh` keep using it. Nothing about rubric evidence
> verification was removed or weakened.
>
> **Split-root note (2026-12-12): the R3 split-root lane went with it.**
> `scripts/evidence/verify-split-root.sh`, `scripts/evidence/verifier.py` and
> `scripts/evidence/test_split_root.py` have been deleted, and the `Rubric
> evidence` job is now one checkout that runs `scripts/evidence/verify-all.sh` —
> the shape AppTheory and TableTheory run, with review of the change as the
> tampering control. The lane it replaced judged a candidate's records against the
> protected `staging` lane's gate registry, which reported an honest record red as
> soon as the candidate legitimately changed the declared environment. Everything
> below that names `verify-split-root.sh`, `scripts/gov-attestation/verifier.py`
> or `test_split_root.py` is part of the dated record, not current state.
>
> What follows is the page as it stood, kept as the dated record of why the lane
> was built and what it proved. It no longer describes state in this repository.

FaceTheory adopts the Factory contract
`contracts/gov-evidence/execution-attestation/v0.1` for the evidence it binds to
execution. This page describes the mechanism FaceTheory ships, and precisely how
much trust it carries today.

**Status: the producer exists; nothing enforces yet.** The review-only lane
produces `isolated_local` evidence and refuses to treat it as merge authority. The
protected producer (`.github/workflows/ci.yml#evidence-attestation-protected`)
produces `protected_attestation_workflow` evidence with a real run/attempt/head/
tree/manifest readback and can classify a candidate merge-eligible when the
candidate moves no pinned path. It is **not** a required check, no ruleset names
it, and its own pull request is review-only because it moves pinned paths.
Nothing on this page authorizes a merge, deploy or release by itself.

## What the lane adds over the verified-once model

[Validation evidence](/development/validation-evidence/) is record-based: a gate
runs locally, the record binds content digests, and CI verifies the record. That
model answers "does this record describe this tree?" It does not answer:

- *which* verifier judged the tree, and whether that verifier came from the tree
  it judged;
- whether the run that produced the evidence was isolated from the steward host;
- what exact run, attempt, head, tree and artifact manifest the evidence binds.

The lane answers the first and third of those with `theorycloud_execution_attestation.v0.1`
documents, and the second with the isolation facts it records for every run. The
fourth — "was this attested by a producer that is itself protected?" — is answered
by the protected producer described below: the trust class is derived from
GitHub's record of the run, not from a label in the document, so a candidate that
adds the job to its own diff gets `protected_event: false` and the local class.

## Policy and proof come from two trees

> **Removed 2026-12-12.** `verify-split-root.sh` no longer exists. `Rubric
> evidence` verifies the candidate's own records in one checkout, matching
> AppTheory and TableTheory. The section is kept as the dated record of the
> mechanism and of the seven refusals it proved.

`scripts/evidence/verify-split-root.sh` separated the two:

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
| `split-root-verifier-stale` | The policy verifier predates `--root`, so it would verify its own records while reporting green. The capability is proved against *content*: the probe root carries a pass-shaped record with no evidence behind it, and a verifier that reports PASS there never read the root. |
| `split-root-verifier-not-ancestor` | The verifier checkout is not reachable from the named protected ref. |
| `protected-ref-invalid` | The reference is not a protected branch. |
| `split-root-policy-inside-candidate` | The policy tree lives inside the candidate tree, so the "policy" is candidate content. |
| `split-root-candidate-inside-policy` | The candidate lives inside the policy tree, so the policy's own enumeration would cover the tree it judges. |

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
| `isolation.py` | Fresh workspace, allowlisted environment, sentinel probes, the encoded containment, the negative egress probe, plan validation, digest-bound execution. |
| `isolation-profile.json` | The encoded containment: the digest-pinned image, `networkEgress: none`, the `--network none` container and the probes a run must satisfy. |
| `producer.py` | The isolated execution producer: runs the plan, writes records, logs, manifest and a review-only attestation. |
| `run_readback.py` | Reads the run back from the run API and derives the runner kind from those facts; refuses a claimed kind that disagrees. |
| `consumer.py` | The fail-closed consumer: `--require review-only` or `--require merge-eligible`. |
| `plan/review-only.json` | The digest-bound command plan the producer executes. |
| `run-review-only-lane.sh` | Produce and verify, end to end, and print what was bound. |

Controls live beside them (`test_attestation.py`, `test_consumer.py`,
`test_isolation.py`, `test_split_root.py`, `test_runner_kind.py`) and run for
real:

```bash
bash scripts/verify-attestation.sh
```

## What "review-only" means here

The producer records the isolation it actually had, and the network mode is
derived from facts it observed rather than declared:

- the workspace is a fresh tree exported from `git archive` of the candidate
  head, and its digest is compared with the digest of the tree inside the
  containment before any command executes;
- the plan runs in a container created with `--network none` from the
  digest-pinned image named in `isolation-profile.json`, as the invoking uid/gid,
  with `--cap-drop ALL` and `no-new-privileges`, and with no host home, no
  container socket, no bind mount and no published port;
- the runtime's own topology is read back — network mode, the networks attached,
  endpoints, port bindings, mounts, extra host entries, devices, the pid/ipc/uts
  namespaces, capabilities, security options — and any disagreement between what
  the profile declares and what the runtime reports refuses the run. A second
  network, a `--add-host` entry, a host device or a shared host namespace is a
  path out of the containment even when the network mode reads `none`, so each is
  its own refusal;
- a negative egress probe runs *inside* that container: it lists the interfaces,
  reads the routing table, resolves the encoded names and attempts the encoded
  connections. `network_egress: none` is recorded only when that probe sees the
  loopback interface alone, no route, and no completed resolution or connection.

The mode is enforced, and provable from the record: the lane re-reads the
documents it just wrote with `isolation.review_only_evidence_errors` and fails
when they do not carry those facts. The earlier lane wrote `network_egress:
restricted` as a constant and reported PASS while the host network was live; that
record shape is refused by the same function and kept as a control.

`restricted` is an encoded mode again, and the encoding is a property set rather
than a word. A profile that declares it must name the network, the `bridge`
driver, `internal: true` and its peer allowlist, and a daemon default name
(`none`, `bridge`, `host`) is refused as a containment. The producer creates the
network with `--internal` — or adopts an existing one only after inspecting it —
attaches the container to it and asks the daemon again, and the derived mode is
`restricted` only when `docker network inspect` says: internal, a bridge driver,
no `EnableIPv6`/`Attachable`/`Ingress`, no masquerade or host-binding option, a
declared subnet, and only the plan's own container plus the peers the profile
declares. A network that is merely *named* `bridge` is the daemon default and
carries NAT, so it derives `reachable`.

The collector's profiles are the other declaration: their commands install
dependencies and fetch pinned toolchains, so no-egress is not truthful for them.
They declare `nat`, and `network_nat_errors` verifies that declaration from the
daemon - a user-defined bridge that is not the daemon default `bridge`, not
internal, no host binding, masquerading not disabled, one subnet, and no peer but
this container. Those properties pin the shape the declaration names; they do not
restrict destinations. `nat` is destination-unrestricted: masquerading is on, so
the container reaches whatever the host routes, including the bridge gateway
address, and no registry-only authority claim about it is true. The containment
that does hold for these profiles is the credential scrub (no host home, no host
socket, no ambient cloud credential) plus the topology controls above. `nat` is
non-attested local source evidence: schema, policy and `ENFORCED_EGRESS_MODES`
admit only `none` and `restricted`, so no protected-attestation record can carry
it. Refusing the disagreement in both directions is what keeps the two
containment modes from drifting into each other: a `nat` profile on an internal
network and a `restricted` profile on a NAT bridge are both refusals.

The gateway address is *not* refused. Docker assigns an IPAM gateway inside an
internal network's own subnet, and it is an address on that subnet rather than a
route off the host; refusing it refused every real `--internal` network and left
the check unable to accept the ordinary daemon shape. It is recorded as a fact
instead, next to the option checks that do describe a way out. The review-only
lane still runs in `none`; `restricted` exists so that a profile asking for it has
something to prove against, instead of a label.

The collector that produces the gate records reads the same properties back:
`scripts/evidence/collect-in-container.sh` hands its container inspect, its
egress network inspect and the credential names it scrubbed to
`scripts/evidence/container_readback.py`, which imports `isolation.py` rather than
restating it. Two readbacks that disagree is how the collector came to accept a
non-internal NAT bridge carrying the encoded name, a `--device`, an `--add-host`
entry and shared host pid/ipc while this lane refused all four.

The protected trust class is not a job name. `run_readback.derive` grants
`fresh_ci_container` only when the run's workflow path and job id are the encoded
producer **and** the run's event is `pull_request_target` — the one candidate-
binding event whose workflow definition comes from the base ref — **and** the
run's own head is the head of the protected ref, read back from the API. A
candidate can add a job called `evidence-attestation-protected` to its own diff
and call the producer against it; on a `pull_request` run that job is candidate
content, so the facts record `protected_spec_match: true` beside
`protected_event: false` and the kind stays `isolated_local_container`.

`.github/workflows/ci.yml` is not affected by either: the lane's own profile
declares `none`, and both modes are read back from the runtime.

What it is not: a kernel syscall sandbox. The boundary is the container that the
digest-pinned runtime enforces, and the runtime itself is trusted. Without a
container runtime there is no containment — the producer refuses with
`isolation-runtime-unavailable` rather than labelling the host context — so the
isolation controls require a container runtime and fail closed without one.

### The runner kind is derived, never labelled

`execution.runner.kind` is a statement about authority, so it cannot be an
argument. `run_readback.py` reads the run from GitHub's own record — the run's
workflow path, event, run attempt, head and the job's runner labels — and derives
the kind from those facts before the producer writes anything:

- without facts only `isolated_local_container` exists;
- a protected kind claimed without facts is refused as `runner-kind-unproven`;
- a claim that disagrees with the facts is refused as `runner-kind-forged`;
- a protected kind claimed *with* facts is re-read from the run API before it is
  believed: `run_readback.revalidate` asks again with the run, attempt, head and
  job the facts name and compares every immutable field including the kind,
  refusing the field that disagreed (`run-facts-forged`). A facts file that claims
  the protected class with nothing to re-read it against is refused
  (`run-facts-unrevalidated`), because `derived_from` is a string a caller can
  type; a missing `gh` is `BLOCKED`, not a traceback. The local class needs no
  re-read, because it names no authority;
- a jobs page that does not report `total_count` is refused
  (`run-jobs-unpaginated`) rather than assumed complete;
- `fresh_ci_container`, and with it the `protected_attestation_workflow` trust
  class, needs **both** the encoded protected producer workflow path and a
  GitHub-hosted runner. A hosted runner alone does not reach it, and a
  self-hosted label never does.

The producer refuses facts naming another run, attempt, head or event, so an older
attempt cannot certify a re-run. `test_runner_kind.py` drives the shipped readback
through a fake `gh` and proves each of those refusals, including the forged label.

That is why the evidence is review-only, why `acceptance.merge_eligible` is
`false`, and why the consumer refuses a merge requirement on it.

A merge-eligible attestation needs `protected_attestation_workflow`, a verifier
checkout from a protected ref with proven ancestry, an independent readback of the
run, attempt, head, tree and artifact manifest, and a verified `pull_request`
source on `refs/pull/<n>/head`. The policy names
`.github/workflows/ci.yml#evidence-attestation-protected` for that producer, and
that job now exists in this tree. Its own pull request moves pinned paths, so its
run is truthfully review-only; a later pull request that moves nothing can be
merge-eligible, which is the shape the migration is for.

The producer has one work tree — the protected ref — and names the candidate by
commit id. It does not use `git worktree`, a clone or a second checkout, and it
deletes nothing recursively: the producer exports the committed candidate tree
with `git archive` into a workspace it created, the consumer digests the
candidate's pinned surface with `git cat-file`, and cleanup is limited to named
artifact files under a validated owned run directory. `test_protected_lane.py`
holds the lane to that statically, against its executable lines, and at runtime,
with a `git` shim that records every argv the judgement really issues.

The candidate does have to reach the protected checkout, and it does so as
objects: the job runs `git fetch ... refs/pull/<n>/head` and nothing else touches
it. That is the shape `actions/untrusted-checkout` warns about, correctly, for a
workflow that then checks the ref out and runs it — so the two halves are pinned
together. `scripts/verify-ci-trigger-parity.sh` requires the fetch (a producer that
never reads the candidate cannot be evidence about the candidate) and refuses a
checkout naming the candidate, and it requires `persist-credentials: false` on
every checkout in that job. `test_protected_lane.py` holds the other half: no lane,
and no argv a real judgement issues, may carry a work-tree mutation
(`checkout`, `switch`, `restore`, `reset`, `stash`, `read-tree`, `merge`, `rebase`,
`cherry-pick`, `apply`), the recorder's own positive control shows a deliberate
`checkout` being seen, and the judged checkout is still on its own branch
afterwards. Candidate bytes leave the object database only through `git cat-file`
(a digest) and `git archive` into a scratch directory the producer owns.

### The target event belongs to exactly one job

The job runs on `pull_request_target`, because that is the only candidate-binding
event whose workflow definition comes from the base ref: the code that judges
arrives from the protected ref, and the candidate arrives as fetched objects. The
trigger is safe only while it stays that narrow. On `pull_request_target`
`actions/checkout` defaults to the **base** ref, so any other job that also ran
there would verify the protected tree and still report its own context name green
for the candidate — a required check satisfied by evidence about a different tree.

Every other job in `ci.yml` therefore names the event in its condition
(`if: github.event_name == 'pull_request' && …`), and `rubric` keeps that conjunct
as part of its pinned shape. `scripts/verify-ci-trigger-parity.sh` enforces the
whole shape: the trigger exists, it is branch-scoped to `staging` alone, exactly
one job opts into it, and every other job names the plain event. The guard's condition
reader unfolds a block scalar (`if: >-`), because reading only the marker would
compare `'>-'` and report every multi-conjunct condition as absent.

That question is asked of the protected lane's own checkout, named by
`--protected-root`, and never of the candidate: there is no default root for it
(`protected-root-missing`), and naming the candidate is refused by name
(`protected-root-is-candidate`), because a candidate that answers whether it may
certify itself can add the producer to its own diff. Enabling the protected
producer as a merge authority is a separate, reviewed step that also touches the
ruleset: the job is not a required check and no ruleset names it, and the
candidate that landed it still reports review-only evidence.

## The pending-policy bootstrap

`bootstrap` in the policy exists for exactly one window: the pull request that
first lands the trust policy. While the protected ref does not carry
`scripts/gov-attestation/attestation-policy.json`, a caller that asks for merge
eligibility gets `BLOCKED` (`protected-policy-pending`) instead of a pass, and
only when it opts in with `--bootstrap-ref`. `BLOCKED` is a non-zero exit and is
never treated as green. The tolerance closes the moment the protected ref carries
the policy path (`bootstrap-closed`).

## Acceptance evidence: what ran, and where

The controls are not one number, because the isolation suite is not the same size
in the two places it runs. Measured on this tree:

| Environment | Execution-isolation controls | Why |
| --- | --- | --- |
| Runtime-reachable host (a container runtime is present) | 114 | The three container-topology controls have a container to inspect: network mode, the attached networks, endpoints, port bindings, mounts, extra host entries, devices, namespaces, capabilities, security options, and the executed tree's digest. |
| Inside the containment (`--network none`, no runtime reachable) | 111 | There is no runtime to inspect from inside, so those three controls do not execute; the enforced backend is `in-context`, and the probe still proves egress `none`. |

The protected-producer suite is a separate set, and it is the same size everywhere
because it needs only `git` and `python3`: `test_protected_lane.py` runs 77
controls over the lane's executable lines, its recorded `git` argv, the pinned-change
classification, the producer-presence refusal, the mismatch refusals and the
cleanup bounds. `scripts/verify-attestation.sh` runs every suite and then asserts
that the producer the policy names is declared by this tree and that no lane script
checks the candidate out.

The lane does not assert either figure. It reads the count each record's own log
reports for the gate that produced it and prints "controls executed in this
containment" in the job summary, so the number a reviewer reads is the number that
ran in that environment — not a constant that drifts from it.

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
