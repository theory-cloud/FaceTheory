import * as React from 'react';

import {
  resolvePreActionDisclosure,
  resolvePreActionDisclosureIds,
} from '../../stitch-admin/pre-action-disclosure-types.js';
import type { PreActionDisclosure } from '../../stitch-admin/pre-action-disclosure-types.js';
import type { WizardSafetyPolicy } from '../../stitch-admin/wizard-types.js';

const h = React.createElement;

export interface PreActionDisclosurePanelProps {
  /** Stable id used to wire the toggle and the disclosure region. */
  panelId: string;
  /** Heading label. */
  label: React.ReactNode;
  /** Optional descriptive copy under the heading. */
  description?: React.ReactNode;
  /** Caller-controlled expansion state. The primitive never toggles itself. */
  expanded: boolean;
  /** The disclosure content (changes / cost / shared / reversibility). */
  disclosure: PreActionDisclosure;
  /** Explicit safety policy marker rendered into the DOM. */
  safetyPolicy: WizardSafetyPolicy;
  /**
   * Host-owned acknowledgement state. Rendered as text; the composite never
   * sets it.
   */
  acknowledged?: boolean;
  /** Fires when the host-owned toggle is activated. */
  onToggle?: () => void;
  /**
   * The action node. Rendered OUTSIDE the disclosure region so activating the
   * action is never accidental while reading the disclosure.
   */
  action?: React.ReactNode;
}

/**
 * Pre-action disclosure composite (pattern G6).
 *
 * Renders what changes, what it costs, what it shares and whether it can be
 * undone BEFORE the action, each with a first-class "not established" variant
 * for what the host could not determine — never a zero, never an empty value.
 * Expansion is host-controlled (`expanded` mirrors into `aria-expanded`), and
 * the action node sits outside the disclosure region.
 */
export function PreActionDisclosurePanel(
  props: PreActionDisclosurePanelProps,
): React.ReactElement {
  const {
    panelId,
    label,
    description,
    expanded,
    disclosure,
    safetyPolicy,
    acknowledged,
    onToggle,
    action,
  } = props;

  const ids = resolvePreActionDisclosureIds(panelId);
  const resolved = resolvePreActionDisclosure(disclosure);

  return h(
    'section',
    {
      className: 'facetheory-stitch-pre-action-disclosure',
      'data-panel-id': panelId,
      'data-disclosure-expanded': expanded ? 'true' : 'false',
      'data-has-unknown-estimate': resolved.hasUnknownEstimate ? 'true' : 'false',
      'data-safety-policy': safetyPolicy,
      style: { display: 'flex', flexDirection: 'column', gap: '10px' },
    },
    h(
      'button',
      {
        id: ids.toggleId,
        type: 'button',
        className: 'facetheory-stitch-pre-action-disclosure-toggle',
        'aria-expanded': expanded,
        'aria-controls': ids.regionId,
        onClick: onToggle,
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
      h('span', null, label),
      h('span', { 'aria-hidden': true }, expanded ? '−' : '+'),
    ),
    description === undefined
      ? null
      : h(
          'p',
          {
            className: 'facetheory-stitch-pre-action-disclosure-description',
            style: { margin: 0, fontSize: '13px' },
          },
          description,
        ),
    h(
      'div',
      {
        id: ids.regionId,
        className: 'facetheory-stitch-pre-action-disclosure-region',
        hidden: !expanded,
        'data-disclosure-region': 'true',
        style: { display: expanded ? 'flex' : 'none', flexDirection: 'column', gap: '8px' },
      },
      h(
        'ul',
        {
          className: 'facetheory-stitch-pre-action-disclosure-changes',
          style: { margin: 0, paddingLeft: '18px' },
        },
        resolved.changes.map((change, index) =>
          h('li', { key: `${index}-${change}` }, change),
        ),
      ),
      resolved.estimates.map((estimate) =>
        h(
          'p',
          {
            key: estimate.subject,
            className: 'facetheory-stitch-pre-action-disclosure-estimate',
            'data-estimate-subject': estimate.subject,
            'data-estimate-known': estimate.unknown ? 'false' : 'true',
            style: { margin: 0, fontSize: '13px' },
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
                    className: 'facetheory-stitch-disclosure-estimate-link',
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
                  { key: 'detail', style: { opacity: 0.9 } },
                  ` — ${estimate.detail}`,
                ),
          ],
        ),
      ),
    ),
    h(
      'p',
      {
        id: ids.acknowledgementId,
        className: 'facetheory-stitch-pre-action-disclosure-acknowledgement',
        style: { margin: 0, fontSize: '12px' },
      },
      acknowledged === true ? 'Acknowledged' : 'Not acknowledged yet',
    ),
    // The action lives outside the disclosure region.
    action === undefined
      ? null
      : h(
          'div',
          {
            id: ids.actionId,
            className: 'facetheory-stitch-pre-action-disclosure-action',
            'data-action-outside-region': 'true',
          },
          action,
        ),
  );
}
