import { defineComponent, h } from 'vue';
import type { PropType, Slots, VNodeChild } from 'vue';

import { resolveOperatorGuardView } from '../../stitch-admin/operator-visibility-types.js';
import type {
  OperatorGuardState,
  OperatorGuardStatus,
  OperatorPlaceholderDataPolicy,
} from '../../stitch-admin/operator-visibility-types.js';
import {
  renderDefaultSlot,
  renderPropContent,
  vnodeChildProp,
} from '../stitch-common.js';
import { OperatorEmptyState } from './operator-notices.js';

export type { OperatorGuardState, OperatorGuardStatus };

export interface GuardedOperatorShellProps {
  guard: OperatorGuardStatus;
  unauthorized?: VNodeChild;
  loading?: VNodeChild;
  error?: VNodeChild;
  /** "We could not check" replacement (pattern G3), distinct from unauthorized. */
  unknown?: VNodeChild;
  placeholderDataPolicy?: OperatorPlaceholderDataPolicy;
}

export const GuardedOperatorShell = defineComponent({
  name: 'FaceTheoryVueGuardedOperatorShell',
  props: {
    guard: {
      type: Object as PropType<OperatorGuardStatus>,
      required: true,
    },
    unauthorized: vnodeChildProp,
    loading: vnodeChildProp,
    error: vnodeChildProp,
    unknown: vnodeChildProp,
    placeholderDataPolicy: {
      type: String as PropType<OperatorPlaceholderDataPolicy>,
      default: 'no-production-like-data',
    },
  },
  setup(props, { slots }) {
    return () =>
      h(
        'section',
        {
          class: `facetheory-stitch-guarded-operator-shell facetheory-stitch-guarded-operator-shell-${props.guard.state}`,
          'data-operator-guard-state': props.guard.state,
          'data-operator-guard-unverified': resolveOperatorGuardView(
            props.guard,
            props.placeholderDataPolicy,
          ).unverified
            ? 'true'
            : undefined,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
            minWidth: 0,
          },
        },
        renderGuardContent(props, slots),
      );
  },
});

function renderGuardContent(
  props: GuardedOperatorShellProps & {
    placeholderDataPolicy: OperatorPlaceholderDataPolicy;
  },
  slots: Slots,
): VNodeChild[] {
  const guard = props.guard;
  if (guard.state === 'authorized') return renderDefaultSlot(slots);

  if (guard.state === 'unauthorized') {
    const fallback =
      slots.unauthorized?.() ?? renderPropContent(props.unauthorized);
    if (fallback.length > 0) return fallback;
  }

  if (guard.state === 'unknown') {
    const fallback = slots.unknown?.() ?? renderPropContent(props.unknown);
    if (fallback.length > 0) return fallback;
  }

  if (guard.state === 'loading') {
    const fallback = slots.loading?.() ?? renderPropContent(props.loading);
    if (fallback.length > 0) return fallback;
  }

  if (guard.state === 'error') {
    const fallback = slots.error?.() ?? renderPropContent(props.error);
    if (fallback.length > 0) return fallback;
  }

  return [
    h(OperatorEmptyState, {
      config: resolveOperatorGuardView(guard, props.placeholderDataPolicy)
        .config,
    }),
  ];
}
