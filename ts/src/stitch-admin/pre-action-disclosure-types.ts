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

/** Label rendered for any estimate the host could not establish. */
export const DISCLOSURE_NOT_ESTABLISHED_LABEL = 'not established';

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
}

export interface PreActionDisclosure {
  /** Concrete changes the action will make. */
  changes?: readonly string[] | undefined;
  cost?: DisclosureEstimate | undefined;
  shared?: DisclosureEstimate | undefined;
  reversibility?: DisclosureEstimate | undefined;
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
  const estimates: ResolvedDisclosureEstimate[] = [];
  for (const subject of ['cost', 'shared', 'reversibility'] as const) {
    const resolved = resolveDisclosureEstimate(subject, disclosure[subject]);
    if (resolved !== undefined) estimates.push(resolved);
  }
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
