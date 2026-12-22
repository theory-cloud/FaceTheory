import * as React from 'react';

import {
  resolveBlockedActionDescriptor,
} from '../../responsive-primitives/index.js';
import type { BlockedActionReason } from '../../responsive-primitives/index.js';
import type { ActionStepInspection } from '../../stitch-admin/action-step-types.js';
import { resolveActionStepIds } from '../../stitch-admin/action-step-types.js';
import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';
import type { WizardSafetyPolicy } from '../../stitch-admin/wizard-types.js';

const h = React.createElement;

export interface ActionStepProps {
  /** Stable key for the step; seeds deterministic ids. */
  stepKey: string;
  /** Step heading. */
  heading: React.ReactNode;
  /** Optional supporting copy under the heading. */
  description?: React.ReactNode;
  /** The single forward action of this step (wizard UX ruling: no parallel CTAs). */
  forward: {
    label: React.ReactNode;
    blocked?: boolean;
    reason?: BlockedActionReason | string | null;
    additionalReasons?: ReadonlyArray<BlockedActionReason | string>;
    id?: string;
  };
  /** The quiet way out. Never styled as consent. */
  exit: {
    label: React.ReactNode;
    href?: string;
    description?: React.ReactNode;
  };
  /** Inspect/refuse affordance: how the person checks state without acting. */
  inspection?: ActionStepInspection;
  /** Optional explicit safety policy marker rendered into the DOM. */
  safetyPolicy?: WizardSafetyPolicy;
  /** Fires only when the forward action is not blocked. */
  onForward?: () => void;
  /** Fires when the exit is a control rather than a link. */
  onExit?: () => void;
  className?: string;
}

/**
 * Single-action step frame (pattern G1).
 *
 * The frame renders exactly one forward action and one separate exit. When the
 * action is blocked the control is NOT natively disabled — it keeps its place
 * in the tab order, renders the missing reason visibly, references it through
 * `aria-describedby`, and suppresses activation so no side effect can occur.
 */
export function ActionStep(props: ActionStepProps): React.ReactElement {
  const {
    className,
    description,
    exit,
    forward,
    heading,
    inspection,
    onExit,
    onForward,
    safetyPolicy,
    stepKey,
  } = props;

  const ids = resolveActionStepIds(stepKey, forward.id, inspection);
  const blockedDescriptor = resolveBlockedActionDescriptor({
    blocked: forward.blocked === true,
    ...(forward.reason === undefined ? {} : { blockedReason: forward.reason }),
    ...(forward.additionalReasons === undefined
      ? {}
      : { blockedReasons: forward.additionalReasons }),
    id: ids.forwardId,
  });
  const reasonNodeId = blockedDescriptor.reasonId ?? ids.reasonId;
  const exitHref = safeNavHref(exit.href);
  const inspectionHref = safeNavHref(inspection?.href);

  const handleForward = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (blockedDescriptor.blocked) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onForward?.();
  };

  return h(
    'section',
    {
      className: ['facetheory-action-step', className].filter(Boolean).join(' '),
      'aria-labelledby': ids.headingId,
      'data-action-step': stepKey,
      'data-forward-blocked': blockedDescriptor.blocked ? 'true' : 'false',
      'data-safety-policy': safetyPolicy,
    },
    h('h2', { id: ids.headingId, className: 'facetheory-action-step__heading' }, heading),
    description === undefined
      ? null
      : h(
          'p',
          { className: 'facetheory-action-step__description' },
          description,
        ),
    blockedDescriptor.blocked
      ? h(
          'div',
          {
            id: reasonNodeId,
            className: 'facetheory-action-step__reason',
            'data-blocked-reason': 'true',
          },
          h(
            'p',
            { className: 'facetheory-action-step__reason-label' },
            blockedDescriptor.reasonLabel,
          ),
          blockedDescriptor.reasonDetail === undefined
            ? null
            : h(
                'p',
                { className: 'facetheory-action-step__reason-detail' },
                blockedDescriptor.reasonDetail,
              ),
          blockedDescriptor.extraReasonLabels.length === 0
            ? null
            : h(
                'ul',
                { className: 'facetheory-action-step__reason-list' },
                blockedDescriptor.extraReasonLabels.map((label, index) =>
                  h('li', { key: `${reasonNodeId}-${index}` }, label),
                ),
              ),
        )
      : null,
    // The forward control never uses the `disabled` attribute: a natively
    // disabled button leaves the tab order, so the reason would be unreachable.
    h(
      'button',
      {
        'aria-describedby': blockedDescriptor.blocked ? reasonNodeId : undefined,
        'aria-disabled': blockedDescriptor.blocked ? true : undefined,
        className: 'facetheory-action-step__forward',
        'data-blocked': blockedDescriptor.blocked ? 'true' : undefined,
        id: ids.forwardId,
        onClick: handleForward,
        type: 'button',
      },
      forward.label,
    ),
    inspection === undefined
      ? null
      : h(
          'div',
          {
            className: 'facetheory-action-step__inspection',
            id: ids.inspectionId,
          },
          inspectionHref === undefined
            ? h('span', null, inspection.label)
            : h(
                'a',
                { href: inspectionHref, rel: 'noopener noreferrer' },
                inspection.label,
              ),
          inspection.detail === undefined
            ? null
            : h(
                'p',
                { className: 'facetheory-action-step__inspection-detail' },
                inspection.detail,
              ),
        ),
    h(
      'div',
      { className: 'facetheory-action-step__exit' },
      exitHref === undefined
        ? h(
            'button',
            {
              className: 'facetheory-action-step__exit-control',
              id: ids.exitId,
              onClick: onExit,
              type: 'button',
            },
            exit.label,
          )
        : h(
            'a',
            {
              className: 'facetheory-action-step__exit-link',
              href: exitHref,
              id: ids.exitId,
              rel: 'noopener noreferrer',
            },
            exit.label,
          ),
      exit.description === undefined
        ? null
        : h(
            'p',
            { className: 'facetheory-action-step__exit-description' },
            exit.description,
          ),
    ),
  );
}
