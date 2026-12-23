/**
 * Framework-neutral types for the `ActionStep` pattern (G1: one valid forward
 * action per guided step, explained when blocked, with a separate exit).
 *
 * Trust boundary (load-bearing):
 *
 *   - Presentational only. The host owns whether a step is blocked, the reason
 *     copy, the navigation target of the exit link, and the action's effect.
 *     FaceTheory never fetches, persists, retries, or computes state.
 *   - The step frame enforces the wizard UX ruling by construction:
 *       * exactly ONE forward action (no parallel CTAs);
 *       * the forward action is never natively `disabled` — a blocked action
 *         keeps its place in the tab order, explains itself through a reason
 *         node referenced by `aria-describedby`, and suppresses activation;
 *       * the exit is a separate, quiet link that does not read as consent.
 *   - Nothing here is derived from `Date.now()` or randomness, so SSR output and
 *     hydrated DOM agree exactly.
 */

import type { BlockedActionReason } from '../responsive-primitives/index.js';
import type { WizardSafetyPolicy } from './wizard-types.js';

/** The single forward action of a step. */
export interface ActionStepForwardAction {
  /** Display label of the forward control. */
  label: string;
  /** True when the action cannot run yet. */
  blocked?: boolean | undefined;
  /** Why the action cannot run. Required in spirit: the frame never disables silently. */
  reason?: BlockedActionReason | string | null | undefined;
  /** Secondary reasons rendered as a list under the primary reason. */
  additionalReasons?: ReadonlyArray<BlockedActionReason | string> | undefined;
  /** Stable id seed for the action and its reason node. */
  id?: string | undefined;
}

/**
 * The quiet way out of a step. Rendered as a real link when `href` is supplied
 * and as a secondary control otherwise, visually subordinate to the forward
 * action so it can never be mistaken for consent.
 */
export interface ActionStepExit {
  /** Display label, e.g. "Not now" or "Back to overview". */
  label: string;
  /** Safe navigation target. Filtered through the Stitch safe-nav guard. */
  href?: string | undefined;
  /** Optional explanatory copy rendered beside the exit. */
  description?: string | undefined;
}

/**
 * Inspecting/refusing affordance: how the person verifies the current state
 * without taking the forward action.
 */
export interface ActionStepInspection {
  /** Display label, e.g. "See what is missing". */
  label: string;
  /** Optional detail copy. */
  detail?: string | undefined;
  /** Optional safe href for a documentation or help route. */
  href?: string | undefined;
}

/** A single-action step. */
export interface ActionStep {
  /** Stable key for the step; seeds deterministic ids. */
  stepKey: string;
  /** Step heading. Adapters narrow this to their node type. */
  heading: unknown;
  /** Optional supporting copy under the heading. */
  description?: unknown;
  forward: ActionStepForwardAction;
  exit: ActionStepExit;
  inspection?: ActionStepInspection;
  /** Optional explicit safety policy marker rendered into the DOM. */
  safetyPolicy?: WizardSafetyPolicy | undefined;
}

/** Deterministic ids the frame wires together. */
export interface ActionStepIds {
  headingId: string;
  forwardId: string;
  reasonId: string;
  exitId: string;
  inspectionId?: string;
}

/** Deterministic id set for a step (ids only: no DOM, safe during SSR). */
export function resolveActionStepIds(
  stepKey: string,
  forwardIdSeed?: string | undefined,
  inspection?: ActionStepInspection | undefined,
): ActionStepIds {
  const seeded = stableActionStepSuffix(stepKey);
  const forwardSuffix =
    forwardIdSeed === undefined
      ? 'forward'
      : stableActionStepSuffix(forwardIdSeed);
  const ids: ActionStepIds = {
    exitId: `facetheory-action-step-${seeded}-exit`,
    forwardId: `facetheory-action-step-${seeded}-${forwardSuffix}`,
    headingId: `facetheory-action-step-${seeded}-heading`,
    reasonId: `facetheory-action-step-${seeded}-reason`,
  };
  if (inspection !== undefined) {
    ids.inspectionId = `facetheory-action-step-${seeded}-inspection`;
  }
  return ids;
}

/** Stable, SSR-safe id suffix for a step key (no randomness, no time). */
export function stableActionStepSuffix(seed: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const safe = seed.replaceAll(/[^A-Za-z0-9_-]+/g, '-').slice(0, 32);
  return `${safe === '' ? 'step' : safe}-${hash.toString(36)}`;
}
