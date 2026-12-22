import { defineComponent, h } from 'vue';
import type { PropType, VNodeChild } from 'vue';

import { resolveBlockedActionDescriptor } from '../../responsive-primitives/index.js';
import type { BlockedActionReason } from '../../responsive-primitives/index.js';
import { resolveActionStepIds } from '../../stitch-admin/action-step-types.js';
import type { ActionStepInspection } from '../../stitch-admin/action-step-types.js';
import type { WizardSafetyPolicy } from '../../stitch-admin/wizard-types.js';
import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';
import { renderPropContent, vnodeChildProp } from '../stitch-common.js';

export interface ActionStepForwardProp {
  label?: VNodeChild;
  blocked?: boolean;
  reason?: BlockedActionReason | string | null;
  additionalReasons?: ReadonlyArray<BlockedActionReason | string>;
  id?: string;
}

export interface ActionStepExitProp {
  label?: VNodeChild;
  href?: string;
  description?: VNodeChild;
}

export interface ActionStepProps {
  stepKey: string;
  heading?: VNodeChild;
  description?: VNodeChild;
  forward: ActionStepForwardProp;
  exit: ActionStepExitProp;
  inspection?: ActionStepInspection;
  safetyPolicy?: WizardSafetyPolicy;
  onForward?: () => void;
  onExit?: () => void;
  class?: string;
}

/**
 * Single-action step frame (pattern G1) — Vue adapter. Mirrors the React
 * adapter node-for-node: one forward action, a separate quiet exit, and a
 * blocked action that explains itself instead of being natively disabled.
 */
export const ActionStep = defineComponent({
  name: 'FaceTheoryVueActionStep',
  props: {
    stepKey: { type: String, required: true },
    heading: vnodeChildProp,
    description: vnodeChildProp,
    forward: {
      type: Object as PropType<ActionStepForwardProp>,
      required: true,
    },
    exit: { type: Object as PropType<ActionStepExitProp>, required: true },
    inspection: {
      type: Object as PropType<ActionStepInspection | undefined>,
      required: false,
    },
    safetyPolicy: {
      type: String as PropType<WizardSafetyPolicy | undefined>,
      required: false,
    },
    onForward: {
      type: Function as PropType<(() => void) | undefined>,
      required: false,
    },
    onExit: {
      type: Function as PropType<(() => void) | undefined>,
      required: false,
    },
    class: { type: String, required: false },
  },
  setup(props) {
    return () => {
      const forward = props.forward;
      const exit = props.exit;
      const inspection = props.inspection;
      const ids = resolveActionStepIds(props.stepKey, forward.id, inspection);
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

      return h(
        'section',
        {
          class: ['facetheory-action-step', props.class].filter(Boolean).join(' '),
          'aria-labelledby': ids.headingId,
          'data-action-step': props.stepKey,
          'data-forward-blocked': blockedDescriptor.blocked ? 'true' : 'false',
          'data-safety-policy': props.safetyPolicy,
        },
        [
          h(
            'h2',
            { id: ids.headingId, class: 'facetheory-action-step__heading' },
            renderPropContent(props.heading),
          ),
          props.description === undefined
            ? null
            : h(
                'p',
                { class: 'facetheory-action-step__description' },
                renderPropContent(props.description),
              ),
          blockedDescriptor.blocked
            ? h(
                'div',
                {
                  id: reasonNodeId,
                  class: 'facetheory-action-step__reason',
                  'data-blocked-reason': 'true',
                },
                [
                  h(
                    'p',
                    { class: 'facetheory-action-step__reason-label' },
                    blockedDescriptor.reasonLabel,
                  ),
                  blockedDescriptor.reasonDetail === undefined
                    ? null
                    : h(
                        'p',
                        { class: 'facetheory-action-step__reason-detail' },
                        blockedDescriptor.reasonDetail,
                      ),
                  blockedDescriptor.extraReasonLabels.length === 0
                    ? null
                    : h(
                        'ul',
                        { class: 'facetheory-action-step__reason-list' },
                        blockedDescriptor.extraReasonLabels.map((label, index) =>
                          h('li', { key: `${reasonNodeId}-${index}` }, label),
                        ),
                      ),
                ],
              )
            : null,
          h(
            'button',
            {
              'aria-describedby': blockedDescriptor.blocked
                ? reasonNodeId
                : undefined,
              'aria-disabled': blockedDescriptor.blocked ? true : undefined,
              class: 'facetheory-action-step__forward',
              'data-blocked': blockedDescriptor.blocked ? 'true' : undefined,
              id: ids.forwardId,
              onClick: (event: MouseEvent) => {
                if (blockedDescriptor.blocked) {
                  event.preventDefault();
                  event.stopPropagation();
                  return;
                }
                props.onForward?.();
              },
              type: 'button',
            },
            renderPropContent(forward.label),
          ),
          inspection === undefined
            ? null
            : h(
                'div',
                {
                  class: 'facetheory-action-step__inspection',
                  id: ids.inspectionId,
                },
                [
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
                        { class: 'facetheory-action-step__inspection-detail' },
                        inspection.detail,
                      ),
                ],
              ),
          h('div', { class: 'facetheory-action-step__exit' }, [
            exitHref === undefined
              ? h(
                  'button',
                  {
                    class: 'facetheory-action-step__exit-control',
                    id: ids.exitId,
                    onClick: () => props.onExit?.(),
                    type: 'button',
                  },
                  renderPropContent(exit.label),
                )
              : h(
                  'a',
                  {
                    class: 'facetheory-action-step__exit-link',
                    href: exitHref,
                    id: ids.exitId,
                    rel: 'noopener noreferrer',
                  },
                  renderPropContent(exit.label),
                ),
            exit.description === undefined
              ? null
              : h(
                  'p',
                  { class: 'facetheory-action-step__exit-description' },
                  renderPropContent(exit.description),
                ),
          ]),
        ],
      );
    };
  },
});
