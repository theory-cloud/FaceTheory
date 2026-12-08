# R2-FT evidence — parsed attributes and template disposition (THE-3817)

Repo-local disposition record for the three findings the R3 strict-CSP work
reported to P-THE-127, plus the two dispositions this assignment decided. Everything
here is source-level (`tier1_emulation`, lab-bound): it proves what the code and
the tests do at this tree. It makes no claim about a deployed Function URL, a
CloudFront distribution, or any other live edge, and it is not an exploit claim.

- Assignment: `asgn_20261208_ft_csp_parsed_attributes_r4`, Linear THE-3817,
  project P-THE-127, milestone R2-FT.
- Base tree: `de76ca21802b3774b8738ac60ac7963e8f82dec4` (`origin/staging`, the
  `#673` merge). `origin/main` (`a0f6452`) is an ancestor, so `staging` does not
  lag the released baseline.
- Branch: `facetheory/csp-parsed-attributes-r4-20261208`, one consolidated PR to
  `staging`. Not merged.

## Artifacts

| Path | What it is |
| --- | --- |
| `row-dispositions.json` | Every row of the assignment with its disposition, its commits, its named repro, its failing-first measurement and its bounds; plus the dispositions this assignment adds and the findings it registers for P-THE-127. |
| `../../../../ts/test/unit/repro_ft_csp_r4_01_nonce_attribute_character_reference.test.ts` | Row 1: decoded nonce values, both consumers, hostile controls. |
| `../../../../ts/test/unit/repro_ft_csp_r4_02_jsonld_type_character_reference.test.ts` | Row 2: decoded script `type`, both readings, hostile controls. |
| `../../../../ts/test/unit/repro_ft_csp_r4_03_template_content_disposition.test.ts` | Row 3: the template readings and the cloned-content transition. |

## The four rows

| Row | Disposition | Why |
| --- | --- | --- |
| 1 — nonce character references | `FIXED_IN_MILESTONE` | The nonce a browser compares is the parsed attribute value. Both consumers now match `decodeHtmlAttributeValue(rawNonce)` exactly, untrimmed and case-sensitively. |
| 2 — JSON-LD `type` character references | `FIXED_IN_MILESTONE` | The strict allowance compares the decoded value; the navigation screen reads the media type a browser reads. The encoded-executable-type acceptance gap the same change closes is recorded below. |
| 3 — template-content disposition | `RETAINED_OVER_STRICTNESS`, decided | Template content is inert as served and active the moment it is cloned. Both readings are pinned with Chrome and jsdom evidence, and the refusal is kept with the clone as its stated reason. |
| 4 — duplicated comment block | `FIXED_IN_MILESTONE` | One verbatim copy of the annotation-xml→svg paragraph removed. Comment text only. |

Row 5 of the assignment is preservation, not a change: the `#671`/`#672`/`#673`
hostile controls, THE-3798's `src`-script fallback, THE-3800's nonce and
foreign-content rules, the inert regions, the linear-time and fail-closed scans and
the single classifier shared by both consumers all keep their tests green — the
suite is 1070 tests with 0 failures at this head.

## Dispositions this assignment adds

| ID | Kind | Statement |
| --- | --- | --- |
| `R4-D1` | New over-strictness, documented | The head JSON-LD allowance is narrowed to the exact spelling the `head` primitive emits: no trim, no prefix match, no MIME parameter reading. `type="application/ld+json; charset=utf-8"` is inert in a browser and is now refused. The test harness's mirror of the rule was narrowed with it so the two cannot diverge. |
| `R4-D2` | Retained over-strictness, decided | Active markup inside `<template>` stays refused. The content is inert in the served document and runs when cloned into it, and the scan cannot see whether it is cloned. The bound — only handler/script/style markup, never ordinary template content — is asserted. |

## Findings registered for P-THE-127

| ID | Severity | Finding | Status |
| --- | --- | --- | --- |
| `FT-R4-F1` | design | `validateFaceNavigationCspDocument` is documented as taking serialized *parsed* markup, and for every attribute except the two this assignment fixed it compares raw markup. A caller that hands it fetched bytes gets no signal that it should have parsed first — URL screening in particular stays raw-value based, so `href="javascript&#58;…"` would pass there while the parsed-path screen refuses the same content. The contract is stated in the function's own documentation and the snapshot path (`validateFaceNavigationCspSnapshot`, which `fetchFaceNavigationSnapshot` uses) has the parsed values; nothing enforces the contract at runtime. | Open, fail-open only for a caller that violates the documented contract. Reported, not fixed: closing it needs a shape decision (parse inside the screen, or refuse input that still contains character references), which is beyond this assignment's rows. |
| `FT-R4-F2` | informational | The strict validator's `<head>` exemption is a byte range, not a tree position, so a nonce-carried `application/ld+json` data block written inside a `<template>` within `<head>` is admitted by the head allowance. Harmless in both readings — an `application/ld+json` element executes in neither the document nor a clone — and pinned by `repro_FT-R4-03` so it is a stated shape rather than an assumption. | Open, no action requested. |

## Re-derive

```bash
cd ts
npx tsx --test test/unit/repro_ft_csp_r4_01_nonce_attribute_character_reference.test.ts
npx tsx --test test/unit/repro_ft_csp_r4_02_jsonld_type_character_reference.test.ts
npx tsx --test test/unit/repro_ft_csp_r4_03_template_content_disposition.test.ts
npx tsx test/run-unit.ts
```

The failing-first measurement for each row is the base tree named in
`row-dispositions.json`: the row's own controls were run against it before the fix
landed, and the count of failing controls at that tree is recorded per row.

## What this evidence does not claim

- No deployed-system proof of any row: whether a real CloudFront/Function-URL edge
  serves the same bytes is a Tier 2 item.
- The `template` disposition rests on parser and browser evidence (jsdom, and
  Google Chrome 156.0.8078.4 headless as recorded in `row-dispositions.json`). It
  is a statement about how a browser treats template content, not a claim about any
  consumer component that clones it.
- No release, tag, asset, workflow, alert or gate change. The bundled-`minimatch`
  advisories (#117–#119) keep their unchanged operator exception; nothing in this
  assignment dismisses or re-scopes them.
- No sibling-repository change: the AppTheory and TableTheory pins are untouched.
