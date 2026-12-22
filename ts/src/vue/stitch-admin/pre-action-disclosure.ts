import { defineComponent, h } from 'vue';
import type { PropType, VNodeChild } from 'vue';

import {
  resolvePreActionDisclosure,
  resolvePreActionDisclosureIds,
} from '../../stitch-admin/pre-action-disclosure-types.js';
import type { PreActionDisclosure } from '../../stitch-admin/pre-action-disclosure-types.js';
import type { WizardSafetyPolicy } from '../../stitch-admin/wizard-types.js';
import { vnodeChildProp } from '../stitch-common.js';

export interface PreActionDisclosurePanelProps {
  panelId: string;
  label?: VNodeChild;
  description?: VNodeChild;
  expanded: boolean;
  disclosure: PreActionDisclosure;
  safetyPolicy: WizardSafetyPolicy;
  acknowledged?: boolean;
  onToggle?: () => void;
  action?: VNodeChild;
}

/**
 * Pre-action disclosure composite (pattern G6) — Vue adapter. Mirrors the
 * React adapter node-for-node: a host-controlled toggle, a disclosure region
 * with first-class "not established" estimates, and the action node rendered
 * outside that region.
 */
export const PreActionDisclosurePanel = defineComponent({
  name: 'FaceTheoryVuePreActionDisclosurePanel',
  props: {
    panelId: { type: String, required: true },
    label: vnodeChildProp,
    description: vnodeChildProp,
    expanded: { type: Boolean, required: true },
    disclosure: {
      type: Object as PropType<PreActionDisclosure>,
      required: true,
    },
    safetyPolicy: {
      type: String as PropType<WizardSafetyPolicy>,
      required: true,
    },
    acknowledged: { type: Boolean, required: false },
    onToggle: { type: Function as PropType<() => void>, required: false },
    action: vnodeChildProp,
  },
  setup(props, { slots }) {
    return () => {
      const ids = resolvePreActionDisclosureIds(props.panelId);
      const resolved = resolvePreActionDisclosure(props.disclosure);
      const acknowledged = props.acknowledged === true;
      const labelNode = props.label ?? slots.label?.();
      const descriptionNode = props.description ?? slots.description?.();
      const actionNode = props.action ?? slots.action?.();

      return h(
        'section',
        {
          class: 'facetheory-stitch-pre-action-disclosure',
          'data-panel-id': props.panelId,
          'data-disclosure-expanded': props.expanded ? 'true' : 'false',
          'data-has-unknown-estimate': resolved.hasUnknownEstimate
            ? 'true'
            : 'false',
          'data-safety-policy': props.safetyPolicy,
          style: { display: 'flex', flexDirection: 'column', gap: '10px' },
        },
        [
          h(
            'button',
            {
              id: ids.toggleId,
              type: 'button',
              class: 'facetheory-stitch-pre-action-disclosure-toggle',
              'aria-expanded': props.expanded ? 'true' : 'false',
              'aria-controls': ids.regionId,
              onClick: () => props.onToggle?.(),
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                padding: '8px 12px',
                border: '1px solid var(--stitch-color-outline-variant, #c8c4d5)',
                borderRadius: 'var(--stitch-radius-md, 10px)',
                background: 'var(--stitch-color-surface-container-low, #f2f3ff)',
                color: 'var(--stitch-color-on-surface, #131b2e)',
                cursor: 'pointer',
              },
            },
            [
              h('span', null, labelNode),
              h('span', { 'aria-hidden': 'true' }, props.expanded ? '−' : '+'),
            ],
          ),
          descriptionNode === undefined || descriptionNode === null
            ? null
            : h(
                'p',
                {
                  class: 'facetheory-stitch-pre-action-disclosure-description',
                  style: { margin: '0', fontSize: '13px' },
                },
                descriptionNode,
              ),
          h(
            'div',
            {
              id: ids.regionId,
              class: 'facetheory-stitch-pre-action-disclosure-region',
              hidden: !props.expanded,
              'data-disclosure-region': 'true',
              style: {
                display: props.expanded ? 'flex' : 'none',
                flexDirection: 'column',
                gap: '8px',
              },
            },
            [
              h(
                'ul',
                {
                  class: 'facetheory-stitch-pre-action-disclosure-changes',
                  style: { margin: '0', paddingLeft: '18px' },
                },
                resolved.changes.map((change, index) =>
                  h('li', { key: `${index}-${change}` }, change),
                ),
              ),
              ...resolved.estimates.map((estimate) =>
                h(
                  'p',
                  {
                    key: estimate.subject,
                    class: 'facetheory-stitch-pre-action-disclosure-estimate',
                    'data-estimate-subject': estimate.subject,
                    'data-estimate-known': estimate.unknown ? 'false' : 'true',
                    style: { margin: '0', fontSize: '13px' },
                  },
                  [
                    h('strong', { key: 'label' }, `${estimate.label}: `),
                    h('span', { key: 'value' }, estimate.value),
                    estimate.href === undefined
                      ? null
                      : h(
                          'a',
                          {
                            key: 'href',
                            href: estimate.href,
                            class: 'facetheory-stitch-disclosure-estimate-link',
                            'data-estimate-href': 'true',
                            target: '_blank',
                            rel: 'noopener noreferrer',
                            style: { marginLeft: '6px' },
                          },
                          estimate.hrefLabel ?? '',
                        ),
                    estimate.detail === undefined
                      ? null
                      : h(
                          'span',
                          { key: 'detail', style: { opacity: '0.9' } },
                          ` — ${estimate.detail}`,
                        ),
                  ],
                ),
              ),
            ],
          ),
          h(
            'p',
            {
              id: ids.acknowledgementId,
              class: 'facetheory-stitch-pre-action-disclosure-acknowledgement',
              style: { margin: '0', fontSize: '12px' },
            },
            acknowledged ? 'Acknowledged' : 'Not acknowledged yet',
          ),
          actionNode === undefined || actionNode === null
            ? null
            : h(
                'div',
                {
                  id: ids.actionId,
                  class: 'facetheory-stitch-pre-action-disclosure-action',
                  'data-action-outside-region': 'true',
                },
                actionNode,
              ),
        ],
      );
    };
  },
});
