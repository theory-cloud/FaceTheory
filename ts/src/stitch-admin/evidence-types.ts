/**
 * Framework-neutral "verified locally" evidence contract (pattern G4).
 *
 * A status backed by named proof says WHICH version was checked, WHERE the check
 * ran, and what it did NOT establish. The unestablished part is rendered as its
 * own list so it can never be read as passed.
 *
 * Trust boundary: every field is caller-supplied. Nothing here is computed from
 * `Date.now()`, `process.version` or the current environment — that is what keeps
 * server render and hydrated DOM identical.
 */

/** Evidence fields shared by audit events and wizard findings. */
export interface VerificationEvidenceInput {
  version?: string | undefined;
  environment?: string | undefined;
  notEstablished?: readonly string[] | undefined;
}

export interface VerificationEvidenceRow {
  key: 'version' | 'environment';
  label: string;
  value: string;
}

export interface VerificationEvidenceSummary {
  /** Ordered version/environment rows to render. */
  rows: readonly VerificationEvidenceRow[];
  /** What the check did not establish. Rendered as its own separate list. */
  notEstablished: readonly string[];
  /** True when the caller supplied anything at all. */
  present: boolean;
}

export const VERIFICATION_EVIDENCE_LABELS = {
  version: 'Version',
  environment: 'Environment',
  notEstablished: 'Not established',
} as const;

/**
 * Resolves the evidence rows. Blank strings are dropped (never rendered as an
 * empty value) so "we did not record a version" cannot look like "version: ".
 */
export function resolveVerificationEvidence(
  input: VerificationEvidenceInput,
): VerificationEvidenceSummary {
  const rows: VerificationEvidenceRow[] = [];
  const push = (
    key: 'version' | 'environment',
    value: string | undefined,
  ): void => {
    if (value === undefined) return;
    const trimmed = value.trim();
    if (trimmed === '') return;
    rows.push({ key, label: VERIFICATION_EVIDENCE_LABELS[key], value: trimmed });
  };
  push('version', input.version);
  push('environment', input.environment);

  const notEstablished = (input.notEstablished ?? [])
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');

  return {
    notEstablished,
    present: rows.length > 0 || notEstablished.length > 0,
    rows,
  };
}
