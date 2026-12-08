# R2-FT evidence — residual remediation (THE-3777)

Repo-local disposition record for the ten queued rows of the 2026-12-06 security
scan packet, plus the review findings THE-3777 carries. Everything here is
source-level (`tier1_emulation`, lab-bound): it proves what the code and the
tests do at this tree, and makes no claim about a deployed Function URL,
CloudFront distribution, or any other live edge.

- Assignment: `asgn_20261208_ft_residual_r2`, Linear THE-3777, project P-THE-127.
- Base tree: `93b19ba668cdcfe77b7663912df45ae0d25ee480` (`origin/staging`).
- Accepted source triage: `../examples-remediation-2026-12-06/scan-triage.json`
  (packet base `8f85e77`, 24 rows: 11 `ADVERSARY_LANE`, 10 `SCAN_OPEN_QUEUED`,
  3 `REFUTED_TESTED_SAFE`). That file is unchanged. This directory dispositions
  the ten it queued; it does not rewrite it.

## Artifacts

| Path | What it is |
| --- | --- |
| `scan-row-dispositions.json` | All ten queued rows with owner, disposition, fixing commits, row-named repro, validation command and reported residuals; plus the preserved process deviations, #668's accepted limits, the unchanged advisory exception and the new findings. |
| `scan-row-dispositions.json#new_findings_reported` | Seven findings discovered while re-proving the rows. Each is reported for visible P-THE-127 ownership rather than absorbed into a refutation. |

## The ten rows

| Row | Disposition | Why |
| --- | --- | --- |
| `occ_30dcc3c91a1b` | `REFUTED_TESTED_SAFE` | Per-route query-variant budget landed 2026-10-18, before the packet's own base. |
| `occ_5f5740211bff` | `REFUTED_TESTED_SAFE` | Method- and body-bearing requests bypass the shared cache, before the base. Re-proved from the code; the engagement refutation is not adopted. |
| `occ_735978c2b7da` | `REFUTED_TESTED_SAFE` | Svelte provenance hrefs are sanitized, before the base. |
| `occ_b4539d952a2e` | `REFUTED_TESTED_SAFE` | Vue and Svelte breadcrumbs route through `safeNavHref`, before the base. |
| `occ_b584bd16bba0` | `REFUTED_TESTED_SAFE` | Sidecars are bound to the committed generation, before the base. |
| `occ_cba85e4d334e` | `REFUTED_TESTED_SAFE` | The start-tag scan became quote-aware 2026-10-18, before the base. |
| `occ_eb7c0120da11` | `REFUTED_TESTED_SAFE` | The destination CSP is parsed and enforced before injection, before the base. |
| `commit:a6894eeb…` | `FIXED_IN_MILESTONE` | Retired hydration data stayed fetchable: both stacks now prune the `_facetheory/data` prefix each one owns alone. |
| `occ_6f7c1aed6b0a69b45e09cde9` | `REFUTED_TESTED_SAFE` | 1 MiB cap, `413` + `connection: close`, loopback default — all before the base. |
| `occ_76983edef828` | `REFUTED_TESTED_SAFE` + `FIXED_IN_MILESTONE` | All 23 example servers already bind loopback; the missing piece was a gate, now `examples-lint`'s `no-wildcard-bind`. |

Nine of ten were stale in the same way: the fix landed 2026-10-18, weeks before
the scan packet's recorded base, so the scanner row describes a tree that no
longer existed. One row (`commit:a6894eeb…`) was live and is fixed here. One row
(`occ_76983edef828`) was both fixed and unguarded, so the guard is the fix.

## Re-derive

```bash
cd ts
npx tsx test/unit/repro_occ_isr_rows.test.ts
npx tsx test/unit/repro_occ_stitch_rows.test.ts
npx tsx test/unit/repro_occ_cba85e4d334e_csp_quoted_gt.test.ts
npx tsx test/unit/repro_occ_eb7c0120da11_spa_csp.test.ts
npx tsx test/unit/repro_occ_6f7c1aed_dev_body_cap.test.ts
npx tsx test/unit/repro_adv_666_01_public_example_key_binding.test.ts
npx tsx test/unit/examples-lint.test.ts
cd .. && node scripts/examples-lint/lint.mjs
cd infra/apptheory-ssr-site && npm test
cd ../apptheory-ssg-isr-site && npm test
```

Each repro was first run against the pre-fix behavior by neutralising the fix in
place (the naive `indexOf('>')` scan, the skipped `validateFaceNavigationCspSnapshot`
call, the raised dev cap and wildcard default, the unsanitized href helpers) and
restoring it; the test body records which neutralisation makes it fail.

## What this evidence does not claim

- No deployed-system proof of any row: the edge behavior of a retired
  `/_facetheory/data/<page>.json` after a real deploy is a Tier 2 item.
- No release, tag, asset, alert or gate change. The bundled-`minimatch`
  exception keeps its 2026-12-14 expiry, unchanged.
- No closure of the seven new findings. They are named with owners so the
  project can carry them visibly.
