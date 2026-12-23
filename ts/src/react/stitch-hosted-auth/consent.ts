import * as React from 'react';

import {
  authConsentItemBackground,
  authConsentItemOpacity,
  resolveConsentDetails,
  resolveConsentGrantedCue,
  type ConsentItemProps as SharedConsentItemProps,
  type ConsentListProps as SharedConsentListProps,
  type ResolvedConsentDetail,
} from '../../stitch-hosted-auth/index.js';
import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';

const h = React.createElement;

export type ConsentItemProps = SharedConsentItemProps<React.ReactNode>;

function renderConsentDetail(detail: ResolvedConsentDetail): React.ReactElement {
  const href = detail.href === undefined ? undefined : safeNavHref(detail.href);
  return h(
    'div',
    {
      key: detail.key,
      className: 'facetheory-stitch-consent-item-detail',
      'data-consent-detail': detail.key,
      style: { display: 'flex', gap: '6px', fontSize: '12px' },
    },
    h(
      'dt',
      {
        className: 'facetheory-stitch-consent-item-detail-label',
        style: { color: 'var(--stitch-color-on-surface-variant, #464553)' },
      },
      detail.label,
    ),
    h(
      'dd',
      { style: { margin: 0, color: 'var(--stitch-color-on-surface, #131b2e)' } },
      href === undefined
        ? detail.value
        : h(
            'a',
            {
              className: 'facetheory-stitch-consent-item-detail-link',
              href,
              style: { color: 'var(--stitch-color-primary, #1f108e)' },
            },
            detail.value,
          ),
    ),
  );
}

/**
 * Single scope / permission line inside an OAuth consent review. Rendered as
 * a Stitch-tonal strip rather than a list row — the design MD explicitly
 * forbids horizontal dividers, so items are separated by vertical gap.
 *
 * Pattern G7: the granted state carries a TEXT cue (never color or opacity
 * alone), and the review fields (duration, expiry, revocation path, return
 * destination, beneficiary, what stays separate) render as definition rows —
 * omitted when the host does not know them, never blanked.
 */
export function ConsentItem(props: ConsentItemProps): React.ReactElement {
  const { label, description, icon, granted } = props;
  const cue = resolveConsentGrantedCue(granted, {
    ...(props.grantedLabel === undefined ? {} : { grantedLabel: props.grantedLabel }),
    ...(props.notGrantedLabel === undefined
      ? {}
      : { notGrantedLabel: props.notGrantedLabel }),
  });
  const details = resolveConsentDetails(props);

  return h(
    'li',
    {
      className: 'facetheory-stitch-consent-item',
      'data-consent-state': cue.granted ? 'granted' : 'not-granted',
      style: {
        display: 'flex',
        alignItems: 'flex-start',
        gap: '12px',
        padding: '12px 16px',
        background: authConsentItemBackground(granted),
        borderRadius: 'var(--stitch-radius-md, 6px)',
        opacity: authConsentItemOpacity(granted),
      },
    },
    icon !== undefined
      ? h(
          'span',
          {
            'aria-hidden': 'true',
            style: {
              fontSize: '18px',
              color: 'var(--stitch-color-primary, #1f108e)',
              flexShrink: 0,
              marginTop: 2,
            },
          },
          icon,
        )
      : null,
    h(
      'div',
      { style: { display: 'flex', flexDirection: 'column', gap: '2px', flex: 1 } },
      h(
        'span',
        {
          className: 'facetheory-stitch-consent-item-label',
          style: {
            fontSize: '14px',
            fontWeight: 500,
            color: 'var(--stitch-color-on-surface, #131b2e)',
          },
        },
        label,
      ),
      h(
        'span',
        {
          className: 'facetheory-stitch-consent-item-cue',
          'data-consent-cue': cue.granted ? 'granted' : 'not-granted',
          style: {
            fontSize: '12px',
            fontWeight: 600,
            color: 'var(--stitch-color-on-surface-variant, #464553)',
          },
        },
        cue.label,
      ),
      description !== undefined
        ? h(
            'span',
            {
              className: 'facetheory-stitch-consent-item-description',
              style: {
                fontSize: '12px',
                color: 'var(--stitch-color-on-surface-variant, #464553)',
              },
            },
            description,
          )
        : null,
      details.length === 0
        ? null
        : h(
            'dl',
            {
              className: 'facetheory-stitch-consent-item-details',
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
                margin: '6px 0 0',
              },
            },
            details.map(renderConsentDetail),
          ),
    ),
  );
}

export interface ConsentListProps
  extends Omit<SharedConsentListProps<React.ReactNode>, 'children'> {
  children: React.ReactNode;
}

/**
 * Vertical list of ConsentItems for OAuth consent screens. Uses a flex column
 * with gap rather than a border-separated list.
 */
export function ConsentList(props: ConsentListProps): React.ReactElement {
  return h(
    'ul',
    {
      className: 'facetheory-stitch-consent-list',
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        margin: 0,
        padding: 0,
        listStyle: 'none',
      },
    },
    props.children,
  );
}
