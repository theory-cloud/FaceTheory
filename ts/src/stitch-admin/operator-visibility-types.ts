/**
 * Authority state for operator-visible data. Operator dashboards often expose
 * imported or observed state before a later gate transition makes it
 * authoritative; model that explicitly instead of hiding it in display copy.
 */
export type AuthorityState = 'authoritative' | 'non-authoritative' | 'unknown';

/**
 * Caller-provided provenance for a value shown in an operator dashboard. Keep
 * values stable and serializable so SSR output and hydrated DOM agree.
 */
export interface ProvenanceMetadata {
  /** Human-readable system/source label, e.g. "Factory import". */
  source: string;
  /** Optional stable source identifier, batch id, or trace id. */
  sourceId?: string;
  /** Optional link to source evidence. Must already be sanitized/allowlisted. */
  href?: string;
  /** ISO-8601 timestamp for when the source observed or imported the data. */
  observedAt?: string;
  /** Human-readable actor/service label. */
  actor?: string;
}

/** Confidence signal for imported or inferred operator data. */
export type ConfidenceLevel = 'high' | 'medium' | 'low' | 'unknown';

export interface ConfidenceMetadata {
  level: ConfidenceLevel;
  /** Optional numeric score in the closed interval [0, 1]. */
  score?: number;
  /** Stable display label supplied by the caller. */
  label?: string;
  /** Short explanation of why this confidence applies. */
  reason?: string;
}

/** Staleness signal for operator-visible data. */
export type StalenessState = 'fresh' | 'stale' | 'unknown';

export interface StalenessMetadata {
  state: StalenessState;
  /** ISO-8601 timestamp for the last successful refresh/import. */
  refreshedAt?: string;
  /** ISO-8601 timestamp after which the data should be considered stale. */
  staleAt?: string;
  /**
   * Stable caller-computed age label, e.g. "refreshed 12 minutes ago".
   * Do not compute this from Date.now() during render.
   */
  ageLabel?: string;
  /** Short explanation of why the value is stale or freshness is unknown. */
  reason?: string;
}

/**
 * Caller-provided correlation identifiers for operator support workflows.
 * Values are normalized before render so badge output is deterministic across
 * SSR and client hydration.
 */
export interface OperatorCorrelationMetadata {
  /** Normalized correlation identifier shown/copied by operators. */
  correlationId: string;
  /** Where the selected correlation ID came from. */
  correlationSource?: string;
  /** Workload/trigger surface, e.g. "http", "eventbridge", or "dynamodb_stream". */
  trigger?: string;
  /** Invocation/request ID when distinct from correlationId. */
  requestId?: string;
}

/**
 * Shared metadata envelope for authority, provenance, confidence, staleness,
 * and correlation. Adapter primitives can render this consistently across
 * React, Vue, and Svelte without each adapter inventing its own data shape.
 */
export interface OperatorVisibilityMetadata {
  authority?: AuthorityState;
  provenance?: ProvenanceMetadata;
  confidence?: ConfidenceMetadata;
  staleness?: StalenessMetadata;
  correlation?: OperatorCorrelationMetadata;
}

/**
 * Guard states for caller-supplied operator authorization.
 *
 * `unknown` is deliberately distinct from `unauthorized` (pattern G3): a check
 * that could not complete is not proof that the person was refused. The guard
 * shell renders "we could not check" copy for `unknown`, keeps the person's
 * safe context (`principalLabel`, `requestId`) and offers the approved help
 * route, without disclosing restricted details.
 */
export type OperatorGuardState =
  | 'authorized'
  | 'unauthorized'
  | 'unknown'
  | 'loading'
  | 'error';

export interface OperatorGuardStatus {
  state: OperatorGuardState;
  /** Stable label for the signed-in principal when available. */
  principalLabel?: string;
  /** Stable explanation for unauthorized/error/unknown states. */
  reason?: string;
  /** Optional request/correlation identifier for support workflows. */
  requestId?: string;
  /**
   * Optional approved help route for this guard state (pattern G3). Rendered as
   * a link with a sanitized href, so a person who was not verified can ask for
   * help without being told they were refused.
   */
  helpRoute?: OperatorHelpRoute;
}

/** Health state for a backend/API capability shown to operators. */
export type OperatorHealthStatus = 'healthy' | 'degraded' | 'down' | 'unknown';

export interface OperatorHealthRow {
  key: string;
  label: string;
  status: OperatorHealthStatus;
  description?: string;
  /** Stable caller-supplied detail such as latency, region, or response code. */
  detail?: string;
  /** ISO-8601 timestamp for the health observation. */
  checkedAt?: string;
  metadata?: OperatorVisibilityMetadata;
}

/** Dimension header for an entity × dimension visibility matrix. */
export interface VisibilityMatrixDimension {
  key: string;
  label: string;
  description?: string;
}

/** Entity row header for an entity × dimension visibility matrix. */
export interface VisibilityMatrixEntity {
  key: string;
  label: string;
  description?: string;
  metadata?: OperatorVisibilityMetadata;
}

export type VisibilityMatrixCellState =
  | 'visible'
  | 'not-visible'
  | 'partial'
  | 'blocked'
  | 'unknown';

export interface VisibilityMatrixCell {
  /** Matches `VisibilityMatrixEntity.key`. */
  entityKey: string;
  /** Matches `VisibilityMatrixDimension.key`. */
  dimensionKey: string;
  state: VisibilityMatrixCellState;
  /** Stable display label, e.g. "Visible" or "No imported record". */
  label?: string;
  /** Optional stable detail copy. */
  detail?: string;
  metadata?: OperatorVisibilityMetadata;
}

export interface VisibilityMatrixRow {
  entity: VisibilityMatrixEntity;
  cells: VisibilityMatrixCell[];
}

/** Intent behind an empty/placeholder operator state. */
export type OperatorEmptyStateIntent =
  | 'no-data'
  | 'not-authorized'
  | 'not-verified'
  | 'not-configured'
  | 'filtered-empty'
  | 'loading'
  | 'error';

/**
 * Approved help route offered beside a guard state. `href` is filtered through
 * the Stitch safe-url guard (`safeNavHref`) before render; a route that is not
 * a safe navigation target is dropped rather than rendered raw.
 */
export interface OperatorHelpRoute {
  /** Link label, e.g. "Request access" or "Contact the operator". */
  label: string;
  /** Target of the help route. */
  href: string;
}

/**
 * Explicit policy marker for placeholders. Operator dashboards must not use
 * production-looking fake partner, tenant, release, or version values.
 */
export type OperatorPlaceholderDataPolicy = 'no-production-like-data';

export interface OperatorEmptyStateConfig {
  intent: OperatorEmptyStateIntent;
  title: string;
  description?: string;
  actionLabel?: string;
  /**
   * Optional approved help route (pattern G3). Rendered as a real link whose
   * href passes the safe-url guard; the primitive never discloses restricted
   * details through it.
   */
  helpRoute?: OperatorHelpRoute;
  placeholderDataPolicy: OperatorPlaceholderDataPolicy;
}

/**
 * The rendered view of a guard status. Shared by the React, Vue and Svelte
 * adapters so the three surfaces cannot drift apart on copy, intent or help
 * route handling.
 */
export interface OperatorGuardView {
  config: OperatorEmptyStateConfig;
  /** True when the guard state means "we could not check" (not "denied"). */
  unverified: boolean;
  /** The approved help route, when the caller supplied one. */
  helpRoute?: OperatorHelpRoute;
}

/**
 * Maps a caller-supplied guard status to the empty-state view every adapter
 * renders. `unknown` never borrows the `not-authorized` copy.
 */
export function resolveOperatorGuardView(
  guard: OperatorGuardStatus,
  placeholderDataPolicy: OperatorPlaceholderDataPolicy,
): OperatorGuardView {
  const helpRoute = guard.helpRoute;
  const withHelp = (
    config: OperatorEmptyStateConfig,
  ): OperatorEmptyStateConfig =>
    helpRoute === undefined ? config : { ...config, helpRoute };

  if (guard.state === 'loading') {
    return {
      config: withHelp({
        intent: 'loading',
        title: 'Checking operator access',
        description: appendOperatorGuardContext(
          'Operator access is being verified before this dashboard renders.',
          guard,
        ),
        placeholderDataPolicy,
      }),
      unverified: false,
      ...(helpRoute === undefined ? {} : { helpRoute }),
    };
  }

  if (guard.state === 'error') {
    return {
      config: withHelp({
        intent: 'error',
        title: 'Operator access unavailable',
        description: appendOperatorGuardContext(
          guard.reason ?? 'The operator access check could not be completed.',
          guard,
        ),
        placeholderDataPolicy,
      }),
      unverified: true,
      ...(helpRoute === undefined ? {} : { helpRoute }),
    };
  }

  if (guard.state === 'unknown') {
    return {
      config: withHelp({
        intent: 'not-verified',
        title: 'Operator access could not be verified',
        description: appendOperatorGuardContext(
          guard.reason ??
            'We could not check whether this principal may view this operator surface. This is not a refusal.',
          guard,
        ),
        placeholderDataPolicy,
      }),
      unverified: true,
      ...(helpRoute === undefined ? {} : { helpRoute }),
    };
  }

  return {
    config: withHelp({
      intent: 'not-authorized',
      title: 'Operator access required',
      description: appendOperatorGuardContext(
        guard.reason ??
          'The signed-in principal is not authorized to view this operator surface.',
        guard,
      ),
      placeholderDataPolicy,
    }),
    unverified: false,
    ...(helpRoute === undefined ? {} : { helpRoute }),
  };
}

/**
 * Appends the person's safe context (principal label, request id) to a guard
 * message. Both are caller-supplied display labels; neither is recomputed.
 */
export function appendOperatorGuardContext(
  base: string,
  guard: OperatorGuardStatus,
): string {
  const details: string[] = [];
  if (guard.principalLabel !== undefined) {
    details.push(`Principal: ${guard.principalLabel}`);
  }
  if (guard.requestId !== undefined) {
    details.push(`Request: ${guard.requestId}`);
  }
  if (details.length === 0) return base;
  return `${base} ${details.join(' · ')}.`;
}
