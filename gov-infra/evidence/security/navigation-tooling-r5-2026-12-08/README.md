# R2-FT evidence — navigation shape, JSON-LD boundaries, shell floor, snapshot layout (THE-3833 / THE-3834 / THE-3826 / THE-3839)

Repo-local disposition record for the four rows of this assignment. Everything here
is source-level (`tier1_emulation`, lab-bound): it proves what the code and the tests
do at this tree. It makes no claim about a deployed Function URL, a CloudFront
distribution, or any other live edge, and it is not an exploit claim.

- Assignment: `asgn_20261208_ft_navigation_tooling_r5`, Linear THE-3833 / THE-3834 /
  THE-3826 / THE-3839, project P-THE-127, milestone R2-FT.
- Base tree: `790b3744104429314af9a8c82e0a54750e9b7b80` (`origin/staging`, the `#674`
  merge). `origin/main` is an ancestor of that merge, so `staging` does not lag the
  released baseline.
- Branch: `facetheory/navigation-tooling-r5-delivery-20261208`, one consolidated PR to
  `staging` (`#676`). Not merged. Rewritten as a new branch when the first branch's
  commit subjects did not meet the wave's `fix:`/`feat:` rule; the validated tree was
  re-delivered byte-for-byte, not rebased.
- Delivery commit: `008bdec35aba733f268cefe3c624b436c52efbee` (tree
  `96daae05784b2d78c9a710aaab18e6b822161508`).
- Rework round 1: `56724da2d43b1f136a58d1cdaca7fe40ef2e658f` (tree
  `3d545b4c1dcd43ece42ef5eec84a92673fe9bde5`), closing review finding
  `FT676-R0-ADV-1`. Appended, never squashed, amended or force-pushed; the delivery
  commit is preserved as history.
- Claim tier: source-level. No release, tag, asset, deployment, alert or gate change.

## Artifacts

| Path | What it is |
| --- | --- |
| `row-dispositions.json` | Every row with its disposition, its commit, its named control, its failing-first measurement, its bounds, and the findings this assignment registers for P-THE-127. |
| `../../../../ts/test/unit/repro_the_3833_fetched_bytes.test.ts` | Row 1: the markup shape, the hostile encoded schemes through both consumers, the ordinary parsed journey, the contract errors, the non-markup refusal, and — rework round 1 — the chained-reference controls with their jsdom parser oracle. |
| `../../../../ts/test/unit/repro_the_3834_head_jsonld_boundaries.test.ts` | Row 2: the retained head/template boundary, the retained parameterised-type over-strictness, the ASCII-whitespace media-type reading, and the production/harness mirror across twelve spellings. |
| `../../../../scripts/test-verify-version-alignment.sh` | Row 3: the shell matrix, the floor source scan, and every version/manifest/docs/tag drift. |
| `../../../../infra/apptheory-ssr-site/test/unit/repro_the_3839_ssr_snapshot_layout.test.ts` | Row 4: the placeholder in the committed snapshots, a different layout's bundle hash still matching, a structural change still failing, and the masked-key positive control. |
| `../../../../infra/apptheory-ssg-isr-site/test/unit/repro_the_3839_ssr_snapshot_layout.test.ts` | Row 4 for the SSG+ISR stack, same four controls. |

## The four rows

| Row | Disposition | Why |
| --- | --- | --- |
| 1 — parsed input versus raw bytes (THE-3833) | `FIXED_IN_MILESTONE` | The screen reads the markup shape instead of assuming it: a serializer-unwritten character reference is decoded before every comparison, an unresolvable reference and a non-markup value are contract errors, and the screen's own refusals keep priority. |
| 2 — head/JSON-LD boundaries (THE-3834) | `RETAINED_WITH_CONTROL_AND_ONE_BEHAVIOUR_FIX` | Two boundaries are retained and pinned with browser and parser evidence (the byte-range template admission, the parameterised-type over-strictness); one behaviour is fixed (the media-type trim is ASCII whitespace, so an inert `text/javascript\u00A0` block is no longer refused). |
| 3 — version-alignment shell contract (THE-3826) | `FIXED_IN_MILESTONE` | The tagged-VERSION read is portable, the Bash 3.2 floor is declared, and a control runs the whole script under every Bash on the host and pins every drift message. |
| 4 — SSR snapshot layout (THE-3839) | `FIXED_IN_MILESTONE` | The `ts/dist` precondition is enforced before any synthesis and the locally built bundle key is masked with a positive control, so both suites reproduce in an independent layout without deleting the artifact verification. |

Row 5 of the assignment is preservation, not a change: the `#671`/`#672`/`#673`/`#674`
hostile controls, THE-3798's `src`-script fallback, THE-3800's nonce and
foreign-content rules, the inert regions, the linear-time and fail-closed scans, the
single classifier shared by both consumers, and the template disposition all keep
their tests green — the suite is 1085 tests with 0 failures at this head (1084 pass /
1 skip on the host, 1083 pass / 2 skip in the container records; the three added tests
are row 1's chained-reference controls).

## Rework round 1 — `FT676-R0-ADV-1`, decode fetched-bytes attributes exactly once

Row 1's shape fix decoded a fetched-bytes value at the input boundary, and two
comparisons downstream then decoded the resolved value again: the nonce in
`isInlineExecutableScript` and the `type` in `readScriptMediaType`. A second pass is
not a browser reading, and it moved values in both directions on both consumers.

Independently reproduced before any code changed — one probe over the same markup,
against the R0 head source and against the base tree (`git archive ts/src` at
`790b374`), with `script-src 'self' 'nonce-abcd'`:

| Markup | A browser reads | R0 head | Base tree |
| --- | --- | --- | --- |
| `<script nonce="ab&#38;#99;d">` | nonce `ab&#99;d` (not granted) | **admitted** — fail-open | refused |
| `<script nonce="ab&#x26;#99;d">` | nonce `ab&#99;d` | **admitted** — fail-open | refused |
| `<script nonce="ab&#38#99;d">` | nonce `ab&#99;d` | **admitted** — fail-open | refused |
| `<script type="text&#38;#47;javascript">` | inert `text&#47;javascript` | **refused** — over-refusal | admitted |
| `<script type="text&#38#47;javascript">` | inert `text&#47;javascript` | **refused** — over-refusal | admitted |

The same five held through `validateFaceNavigationCspDocument` and through the
head/body/view strings of `validateFaceNavigationCspSnapshot`.

`56724da` removes the second decode: the boundary owns the one browser-faithful pass
and the comparisons read the value it produced. The snapshot screen's document/body
attributes arrive parsed from the destination parse and are screened unchanged, so the
invariant holds on that path by construction.

The controls take their expected reading from a jsdom parse of the same markup rather
than from a hand-written assumption, and assert that the expected verdict follows from
that parsed value:

- chained decimal, hexadecimal and unterminated ampersands in the nonce — decimal,
  hexadecimal, unterminated — through the document consumer and the snapshot consumer
  (`headHtml`, `bodyHtml`, `viewHtml`);
- the same three spellings in the `type`, through the same consumers;
- the single-pass encoding of the granted nonce (`nonce="ab&#99;d"`) still admitted, so
  the fix is not "stop decoding";
- the single-pass encoding of the executable type (`type="text&#47;javascript"`) still
  refused;
- the granted nonce and the inert `application/ld+json` data block unchanged;
- the parsed-and-serialized journey refusing the same chained value, with the raw
  journey agreeing.

Measured: at the R0 head the file is 8 pass / 3 fail; here it is 11 pass / 0 fail. Every
R5 encoded-scheme, literal-scheme, contract-error, executable-type, JSON-LD and
both-consumer control keeps its verdict.

## Re-derive

```bash
cd ts
npx tsx --test test/unit/repro_the_3833_fetched_bytes.test.ts
npx tsx --test test/unit/repro_the_3834_head_jsonld_boundaries.test.ts

cd ..
bash scripts/test-verify-version-alignment.sh

cd infra/apptheory-ssr-site && npx tsx --test test/unit/repro_the_3839_ssr_snapshot_layout.test.ts
cd ../apptheory-ssg-isr-site && npx tsx --test test/unit/repro_the_3839_ssr_snapshot_layout.test.ts
```

The failing-first measurement for each row is the base tree named in
`row-dispositions.json`: the row's controls were run against it before the fix landed,
and what they reported there is recorded per row. For row 4 the base measurement is
also the reconstruction named under `independentReconstruction`, because the defect
was a property of the install layout rather than of a single test.

## What this evidence does not claim

- No deployed-system proof of any row: whether a real CloudFront/Function-URL edge
  serves the same bytes is a Tier 2 item.
- The parser and browser readings are statements about jsdom and about Google Chrome
  159.0.8154.59 headless on this host, recorded per row. They are not claims about
  every engine, and the one place where this build disagrees with the R4 record is
  registered as `FT-R5-F2` instead of being smoothed over.
- The navigation screen's shape signal is bound to HTML serialization behaviour. If a
  serializer ever emitted a character reference outside the five it writes today, the
  set in `src/navigation-csp.ts` would need the same change — which is why the
  evidence is stated as serializer behaviour with the two engines that were checked,
  not as a property of "HTML".
- No release, tag, asset, workflow, alert or gate change. The bundled-`minimatch`
  advisories (#117–#119) keep their unchanged operator exception; nothing in this
  assignment dismisses or re-scopes them.
- No sibling-repository change: the AppTheory and TableTheory pins are untouched.
