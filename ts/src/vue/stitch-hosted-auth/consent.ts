import { defineComponent, h } from 'vue';
import type { VNodeChild } from 'vue';

import {
  authConsentItemBackground,
  authConsentItemOpacity,
  resolveConsentDetails,
  resolveConsentGrantedCue,
  type ResolvedConsentDetail,
} from '../../stitch-hosted-auth/index.js';
import { safeNavHref } from '../../stitch-shell/safe-nav-href.js';

import {
  renderDefaultSlot,
  renderPropContent,
  vnodeChildProp,
} from '../stitch-common.js';

function renderConsentDetail(detail: ResolvedConsentDetail): VNodeChild {
  const href = detail.href === undefined ? undefined : safeNavHref(detail.href);
  return h(
    'div',
    {
      key: detail.key,
      class: 'facetheory-stitch-consent-item-detail',
      'data-consent-detail': detail.key,
      style: { display: 'flex', gap: '6px', fontSize: '12px' },
    },
    [
      h(
        'dt',
        {
          class: 'facetheory-stitch-consent-item-detail-label',
          style: { color: 'var(--stitch-color-on-surface-variant, #464553)' },
        },
        detail.label,
      ),
      h(
        'dd',
        { style: { margin: '0', color: 'var(--stitch-color-on-surface, #131b2e)' } },
        href === undefined
          ? detail.value
          : h(
              'a',
              {
                class: 'facetheory-stitch-consent-item-detail-link',
                href,
                style: { color: 'var(--stitch-color-primary, #1f108e)' },
              },
              detail.value,
            ),
      ),
    ],
  );
}

/**
 * Consent review row (pattern G7) — Vue adapter. Mirrors the React adapter:
 * text/aria granted cue plus definition rows for duration, expiry, revocation
 * path, return destination, beneficiary and what stays separate, omitted when
 * the host does not know them.
 */
export const ConsentItem = defineComponent({
  name: 'FaceTheoryVueConsentItem',
  props: {
    label: { ...vnodeChildProp, required: true },
    description: vnodeChildProp,
    icon: vnodeChildProp,
    granted: { type: Boolean, default: false },
    duration: { type: String, required: false },
    expiresAt: { type: String, required: false },
    revocationPath: { type: String, required: false },
    returnDestination: { type: String, required: false },
    beneficiary: { type: String, required: false },
    whatStaysSeparate: { type: String, required: false },
    grantedLabel: { type: String, required: false },
    notGrantedLabel: { type: String, required: false },
  },
  setup(props) {
    return () => {
      const cue = resolveConsentGrantedCue(props.granted, {
        ...(props.grantedLabel === undefined ? {} : { grantedLabel: props.grantedLabel }),
        ...(props.notGrantedLabel === undefined
          ? {}
          : { notGrantedLabel: props.notGrantedLabel }),
      });
      const details = resolveConsentDetails({
        duration: props.duration,
        expiresAt: props.expiresAt,
        revocationPath: props.revocationPath,
        returnDestination: props.returnDestination,
        beneficiary: props.beneficiary,
        whatStaysSeparate: props.whatStaysSeparate,
      });

      return h(
        'li',
        {
          class: 'facetheory-stitch-consent-item',
          'data-consent-state': cue.granted ? 'granted' : 'not-granted',
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px',
            padding: '12px 16px',
            background: authConsentItemBackground(props.granted),
            borderRadius: 'var(--stitch-radius-md, 6px)',
            opacity: authConsentItemOpacity(props.granted),
          },
        },
        [
          props.icon !== undefined
            ? h(
                'span',
                {
                  'aria-hidden': 'true',
                  style: {
                    fontSize: '18px',
                    color: 'var(--stitch-color-primary, #1f108e)',
                    flexShrink: 0,
                    marginTop: '2px',
                  },
                },
                renderPropContent(props.icon),
              )
            : null,
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
                flex: 1,
              },
            },
            [
              h(
                'span',
                {
                  class: 'facetheory-stitch-consent-item-label',
                  style: {
                    fontSize: '14px',
                    fontWeight: 500,
                    color: 'var(--stitch-color-on-surface, #131b2e)',
                  },
                },
                renderPropContent(props.label),
              ),
              h(
                'span',
                {
                  class: 'facetheory-stitch-consent-item-cue',
                  'data-consent-cue': cue.granted ? 'granted' : 'not-granted',
                  style: {
                    fontSize: '12px',
                    fontWeight: 600,
                    color: 'var(--stitch-color-on-surface-variant, #464553)',
                  },
                },
                cue.label,
              ),
              props.description !== undefined
                ? h(
                    'span',
                    {
                      class: 'facetheory-stitch-consent-item-description',
                      style: {
                        fontSize: '12px',
                        color:
                          'var(--stitch-color-on-surface-variant, #464553)',
                      },
                    },
                    renderPropContent(props.description),
                  )
                : null,
              details.length === 0
                ? null
                : h(
                    'dl',
                    {
                      class: 'facetheory-stitch-consent-item-details',
                      style: {
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '2px',
                        margin: '6px 0 0',
                      },
                    },
                    details.map(renderConsentDetail),
                  ),
            ],
          ),
        ],
      );
    };
  },
});

export const ConsentList = defineComponent({
  name: 'FaceTheoryVueConsentList',
  setup(_props, { slots }) {
    return () =>
      h(
        'ul',
        {
          class: 'facetheory-stitch-consent-list',
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            margin: 0,
            padding: 0,
            listStyle: 'none',
          },
        },
        renderDefaultSlot(slots),
      );
  },
});
