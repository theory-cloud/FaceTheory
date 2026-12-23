import type { OperatorEmptyStateIntent } from '../../stitch-admin/operator-visibility-types.js';

/**
 * Rendered intent labels for the Svelte operator empty state. Kept beside the
 * component so the guard shell and the standalone empty state cannot drift.
 */
export const OPERATOR_EMPTY_INTENT_LABELS: Readonly<
  Record<OperatorEmptyStateIntent, string>
> = {
  'no-data': 'No data',
  'not-authorized': 'Not authorized',
  'not-verified': 'Not verified',
  'not-configured': 'Not configured',
  'filtered-empty': 'No matching results',
  loading: 'Loading',
  error: 'Unavailable',
};

export function operatorEmptyStateIntentLabel(
  intent: OperatorEmptyStateIntent,
): string {
  return OPERATOR_EMPTY_INTENT_LABELS[intent];
}
