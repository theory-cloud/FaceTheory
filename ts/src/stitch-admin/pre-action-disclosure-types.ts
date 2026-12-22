/**
 * Framework-neutral types for the pre-action disclosure (G6: what a step
 * changes, what it costs, what it shares, and whether it can be undone — shown
 * before the action, with an explicit "unknown" variant for each).
 *
 * Trust boundary:
 *
 *   - Presentational only. The host supplies every line and estimate. An
 *     estimate the host could not establish is expressed as
 *     `{ kind: 'unknown' }` and renders the not-established label — never a
 *     zero, never an em dash, never nothing at all.
 *   - Expansion is host-controlled: the primitive mirrors `expanded` into
 *     `aria-expanded` and never toggles itself, so SSR and hydration cannot
 *     disagree about what is open.
 *   - In the composite (`PreActionDisclosurePanel`) the action node is rendered
 *     OUTSIDE the disclosure region, so activating the action is never
 *     accidental while reading the disclosure.
 */

import type { WizardSafetyPolicy } from './wizard-types.js';
import { safeMetadataHref } from './safe-url.js';

/** Label rendered for any estimate the host could not establish. */
export const DISCLOSURE_NOT_ESTABLISHED_LABEL = 'not established';

/**
 * The three estimates every disclosure surface renders, in render order.
 *
 * `PreActionDisclosurePanel`, the standalone `DisclosurePanel` and
 * `WizardReconciliationPlanPanel` all read this same list through
 * `resolveDisclosureEstimates`, so cost / shared / reversibility mean one
 * thing and format one way wherever a host shows them.
 */
export const DISCLOSURE_ESTIMATE_SUBJECTS = [
  'cost',
  'shared',
  'reversibility',
] as const;

/** Default link text for an estimate that carries a safe `href`. */
export const DISCLOSURE_ESTIMATE_LINK_LABEL = 'Details';

/** Section labels used when the host does not supply one. */
export const DISCLOSURE_SECTION_LABELS = {
  changes: 'What changes',
  cost: 'What it costs',
  shared: 'What it shares',
  reversibility: 'Can it be undone',
} as const;

export type DisclosureSubject = keyof typeof DISCLOSURE_SECTION_LABELS;

/**
 * A single estimate (cost, sharing, reversibility).
 *
 * `kind: 'unknown'` is a first-class value, not an absent field: "the cost is
 * not known yet" is information the person needs before acting.
 */
export interface DisclosureEstimate {
  kind: 'known' | 'unknown';
  /** Section label override, e.g. "Estimated monthly cost". */
  label?: string | undefined;
  /** Value for `kind: 'known'`, e.g. "There is no new hosting charge". */
  value?: string | undefined;
  /** Detail copy rendered under the value or the not-established label. */
  detail?: string | undefined;
  /**
   * Optional link to the explanation behind the estimate. Filtered through
   * `safeMetadataHref` at resolution time, so an obfuscated or non-HTTP(S)
   * scheme never reaches an anchor. Adapters render it with
   * `rel="noopener noreferrer"` and `target="_blank"`.
   */
  href?: string | undefined;
  /** Link text for `href`; defaults to `DISCLOSURE_ESTIMATE_LINK_LABEL`. */
  hrefLabel?: string | undefined;
}

/**
 * The cost / shared / reversibility estimate triple. This is the shape the
 * standalone `DisclosurePanel` props, the `WizardReconciliationPlan` envelope
 * and the pre-action disclosure composite all extend, so there is one set of
 * fields — not three divergent ones — across the three surfaces.
 */
export interface DisclosureEstimateSet {
  cost?: DisclosureEstimate | undefined;
  shared?: DisclosureEstimate | undefined;
  reversibility?: DisclosureEstimate | undefined;
}

export interface PreActionDisclosure extends DisclosureEstimateSet {
  /** Concrete changes the action will make. */
  changes?: readonly string[] | undefined;
}

/** Resolved text for one estimate. */
export interface ResolvedDisclosureEstimate {
  subject: DisclosureSubject;
  label: string;
  /** The text the person reads. Never empty; never "0" for an unknown value. */
  value: string;
  /** True when the host could not establish the value. */
  unknown: boolean;
  detail?: string;
  /** Sanitized link target (only ever `http:`, `https:` or relative). */
  href?: string;
  /** Link text, present only together with `href`. */
  hrefLabel?: string;
}

/**
 * Resolves one estimate for render.
 *
 * An `unknown` estimate renders `DISCLOSURE_NOT_ESTABLISHED_LABEL` prefixed
 * with the subject, e.g. "Cost: not established", and a known estimate with an
 * empty value is treated as unknown so a blank can never look like a zero.
 */
export function resolveDisclosureEstimate(
  subject: DisclosureSubject,
  estimate: DisclosureEstimate | undefined,
  labelOverride?: string | undefined,
): ResolvedDisclosureEstimate | undefined {
  if (estimate === undefined) return undefined;
  const label =
    estimate.label ??
    labelOverride ??
    DISCLOSURE_SECTION_LABELS[subject];
  const knownValue = (estimate.value ?? '').trim();
  const unknown = estimate.kind === 'unknown' || knownValue === '';
  const resolved: ResolvedDisclosureEstimate = {
    label,
    subject,
    unknown,
    value: unknown ? DISCLOSURE_NOT_ESTABLISHED_LABEL : knownValue,
  };
  if (estimate.detail !== undefined) resolved.detail = estimate.detail;
  const href = safeMetadataHref(estimate.href);
  if (href !== undefined) {
    resolved.href = href;
    resolved.hrefLabel =
      estimate.hrefLabel ?? DISCLOSURE_ESTIMATE_LINK_LABEL;
  }
  return resolved;
}

/**
 * Resolves the cost / shared / reversibility estimate set for render.
 *
 * This is the single resolver every disclosure surface uses —
 * `PreActionDisclosurePanel`, `DisclosurePanel` and
 * `WizardReconciliationPlanPanel` — so an omitted estimate is absent
 * everywhere and an `unknown` one renders the same not-established label,
 * in the same order, in all three adapters and all three surfaces.
 */
export function resolveDisclosureEstimates(
  estimates: DisclosureEstimateSet,
): ResolvedDisclosureEstimate[] {
  const resolved: ResolvedDisclosureEstimate[] = [];
  for (const subject of DISCLOSURE_ESTIMATE_SUBJECTS) {
    const estimate = resolveDisclosureEstimate(subject, estimates[subject]);
    if (estimate !== undefined) resolved.push(estimate);
  }
  return resolved;
}

export interface ResolvedPreActionDisclosure {
  changes: readonly string[];
  estimates: readonly ResolvedDisclosureEstimate[];
  /** True when at least one estimate is unknown. */
  hasUnknownEstimate: boolean;
}

/** Deterministic resolution of the whole disclosure. */
export function resolvePreActionDisclosure(
  disclosure: PreActionDisclosure,
): ResolvedPreActionDisclosure {
  const estimates = resolveDisclosureEstimates(disclosure);
  return {
    changes: disclosure.changes ?? [],
    estimates,
    hasUnknownEstimate: estimates.some((estimate) => estimate.unknown),
  };
}

/** Deterministic ids the composite wires between toggle, region and action. */
export interface PreActionDisclosureIds {
  toggleId: string;
  regionId: string;
  actionId: string;
  acknowledgementId: string;
}

export function resolvePreActionDisclosureIds(
  panelId: string,
): PreActionDisclosureIds {
  const safe = panelId.replaceAll(/[^A-Za-z0-9_-]+/g, '-');
  return {
    acknowledgementId: `${safe}-acknowledgement`,
    actionId: `${safe}-action`,
    regionId: `${safe}-disclosure`,
    toggleId: `${safe}-toggle`,
  };
}

/**
 * Props for the pre-action disclosure composite. Adapters add the action slot
 * (a node rendered outside the disclosure region) and the optional
 * acknowledgement slot.
 */
export interface PreActionDisclosurePanelProps {
  /** Stable id used to wire the toggle and the disclosure region. */
  panelId: string;
  /** Heading label. Adapters narrow this to their node type. */
  label: unknown;
  /** Optional descriptive copy under the heading. */
  description?: unknown;
  /** Caller-controlled expansion state. The primitive never toggles itself. */
  expanded: boolean;
  /** The disclosure content. */
  disclosure: PreActionDisclosure;
  /** Explicit safety policy marker rendered into the DOM. */
  safetyPolicy: WizardSafetyPolicy;
  /**
   * Host-owned acknowledgement state: `true` when the person has acknowledged
   * the disclosure. Rendered as text ("Acknowledged" / "Not acknowledged yet").
   * The composite never sets it.
   */
  acknowledged?: boolean | undefined;
}
