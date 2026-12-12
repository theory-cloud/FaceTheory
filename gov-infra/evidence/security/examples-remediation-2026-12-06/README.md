# M3-FT evidence — examples remediation (THE-3761)

Repo-local evidence for the FaceTheory half of the 2026-12-06 security,
observability and v2-data remediation wave. Everything here is source-level
(`tier1_emulation`): it proves what the code and the local harness do, and it
makes no claim about a deployed Function URL, CloudFront distribution, or any
other live edge.

- Base tree: `8f85e77cded5520c31f9da3e2f8932a9b030e091` (`origin/staging`).
- Findings: FT-1 … FT-5 and EXAMPLES-LINT-FT, from
  `/tmp/red-engagement/T2-FA-LAB-REMEDIATION-PACKET.md` (Part 2).
- Scan triage: `scan-triage.json` classifies all 24 rows of
  `/tmp/factory-theory-cloud-FaceTheory-security-2026-12-06/findings.json`.

## Artifacts

| Path | What it is |
| --- | --- |
| `scan-triage.json` | All 24 scan rows with disposition, milestone owner, rationale, source locations and evidence. |
| `repro/ft-<n>-red.log` | The `repro_FT-<n>` test run against the base tree, before the fix (nonzero exit). |
| `repro/ft-<n>-green.log` | The same run after the fix (exit 0). |
| `repro/examples-lint-red.log` | `examples-lint` over the base versions of the two pre-fix examples it refuses. |
| `repro/examples-lint-green.log` | `make examples-lint` on the fixed tree. |

The `repro_*` tests are permanent regression tests: `ts/test/unit/repro_ft_1_*`,
`repro_ft_2_*`, `repro_ft_3_*`, `repro_ft_4_*`, `repro_ft_5_*`, and
`ts/test/unit/examples-lint.test.ts` for the shared invariants.

## Dispositions

`scan-triage.json` uses five labels:

- `REFUTED_TESTED_SAFE` — the current tree refuses the shape and a test proves it.
- `SCAN_OPEN_QUEUED` — no verdict this milestone; source evidence recorded and
  the work is queued with a named owner.
- `ADVERSARY_LANE` — a CI, gate, or governance claim owned by the M1-ADV
  trust-chain milestone. No remediation is authorized in M3-FT.
- `INTENDED_DESIGN` — documented, operator-ruled posture.
- `FIXED_IN_MILESTONE` — fixed by this change set.

Totals for the 24 scan rows: 11 `ADVERSARY_LANE`, 10 `SCAN_OPEN_QUEUED`, 3
`REFUTED_TESTED_SAFE`. The engagement's two tested-safe refutations
(`FT-SCAN-ISR-POISON`, `FT-SCAN-ORIGIN-STEERING`) are preserved verbatim in the
same file, including the latent unescaped-slug note.

## Re-derive

```bash
cd ts && npx tsx --test test/unit/repro_ft_1_lambda_url_path_markup.test.ts
cd ts && npx tsx --test test/unit/repro_ft_1_apptheory_lambda_url_markup.test.ts
cd ts && npx tsx --test test/unit/repro_ft_2_control_plane_preset_auth.test.ts
cd ts && npx tsx --test test/unit/repro_ft_3_operator_visibility_auth.test.ts
cd ts && npx tsx --test test/unit/repro_ft_4_strict_csp_sidecar_session.test.ts
cd ts && npx tsx --test test/unit/repro_ft_5_isr_tenant_boundary.test.ts
cd ts && npx tsx --test test/unit/examples-lint.test.ts
make examples-lint
```

## What this evidence does not claim

- No deployed-system proof. FT-1's real Function URL edge behavior (whether the
  managed edge forwards raw `<>` to the handler) stays a Tier 2 red-queue item.
- No tenancy model. FT-5 makes a request-triggered refusal a `400`; the
  trusted-header stripping contract is unchanged and remains the edge's job.
- No authentication product. The example sessions are example-only, verify
  credentials they did not issue, and live entirely under `ts/examples/`.
