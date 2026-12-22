import * as React from 'react';

import { resolveOperatorGuardView } from '../../stitch-admin/operator-visibility-types.js';
import type {
  OperatorEmptyStateConfig,
  OperatorGuardState,
  OperatorGuardStatus,
  OperatorPlaceholderDataPolicy,
} from '../../stitch-admin/operator-visibility-types.js';
import { OperatorEmptyState } from './operator-notices.js';

const h = React.createElement;

export type { OperatorGuardState, OperatorGuardStatus };

export interface GuardedOperatorShellProps {
  /** Caller-supplied guard status; FaceTheory never reads auth/session globals. */
  guard: OperatorGuardStatus;
  /** Content rendered only when `guard.state === "authorized"`. */
  children?: React.ReactNode;
  /** Optional caller-rendered replacement for the default unauthorized state. */
  unauthorized?: React.ReactNode;
  /** Optional caller-rendered replacement for the default loading state. */
  loading?: React.ReactNode;
  /** Optional caller-rendered replacement for the default error state. */
  error?: React.ReactNode;
  /**
   * Optional caller-rendered replacement for the default `unknown` state —
   * "we could not check" (pattern G3). Distinct from `unauthorized`: a failed
   * read is not proof of denial.
   */
  unknown?: React.ReactNode;
  /** Optional deterministic placeholder policy marker for generated states. */
  placeholderDataPolicy?: OperatorPlaceholderDataPolicy;
}

/**
 * Small presentational guard shell for operator surfaces. The caller owns auth
 * and supplies the stable guard state; this component only selects the stateful
 * view so SSR and hydration choose the same subtree.
 */
export function GuardedOperatorShell(
  props: GuardedOperatorShellProps,
): React.ReactElement {
  const {
    guard,
    children,
    unauthorized,
    loading,
    error,
    unknown,
    placeholderDataPolicy = 'no-production-like-data',
  } = props;
  const view = resolveOperatorGuardView(guard, placeholderDataPolicy);

  return h(
    'section',
    {
      className: `facetheory-stitch-guarded-operator-shell facetheory-stitch-guarded-operator-shell-${guard.state}`,
      'data-operator-guard-state': guard.state,
      'data-operator-guard-unverified': view.unverified ? 'true' : undefined,
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: '16px',
        minWidth: 0,
      },
    },
    renderGuardContent({
      guard,
      view,
      children,
      unauthorized,
      loading,
      error,
      unknown,
    }),
  );
}

function renderGuardContent(props: {
  guard: OperatorGuardStatus;
  view: ReturnType<typeof resolveOperatorGuardView>;
  children?: React.ReactNode;
  unauthorized?: React.ReactNode;
  loading?: React.ReactNode;
  error?: React.ReactNode;
  unknown?: React.ReactNode;
}): React.ReactNode {
  const { guard, view, children, unauthorized, loading, error, unknown } =
    props;

  if (guard.state === 'authorized') return children;
  if (guard.state === 'unauthorized' && unauthorized !== undefined) {
    return unauthorized;
  }
  if (guard.state === 'unknown' && unknown !== undefined) return unknown;
  if (guard.state === 'loading' && loading !== undefined) return loading;
  if (guard.state === 'error' && error !== undefined) return error;

  return h(OperatorEmptyState, { config: view.config });
}
