import { defineComponent, h, ref } from 'vue';
import type { PropType } from 'vue';

import { stableIdSuffix } from '../../responsive-primitives/index.js';
import {
  COPY_FALLBACK_CLASS,
  COPY_FALLBACK_LABEL,
  COPY_IDLE_OUTCOME,
  COPY_STATUS_REGION_CLASS,
  COPY_SUCCESS_MESSAGE,
  copyFailedOutcome,
  copySucceededOutcome,
  resolveCopyableCodeIds,
  writeTextToClipboard,
} from '../../stitch-admin/copyable-code-types.js';
import type { CopyOutcome } from '../../stitch-admin/copyable-code-types.js';
import { renderDefaultSlot } from '../stitch-common.js';

export interface CopyableCodeProps {
  code: string;
  copyLabel?: string;
  size?: 'sm' | 'md';
  onCopy?: (code: string) => void;
  onCopyFailed?: (code: string) => void;
  idSeed?: string;
}

/**
 * Copy-with-fallback (pattern G5) — Vue adapter. Mirrors the React adapter:
 * awaited clipboard write, single polite status region, selectable fallback
 * without ellipsis, and a "Copied" substitution that never implies a
 * connection was established.
 */
export const CopyableCode = defineComponent({
  name: 'FaceTheoryVueCopyableCode',
  props: {
    code: { type: String, required: true },
    copyLabel: { type: String, default: 'Copy' },
    size: {
      type: String as PropType<'sm' | 'md'>,
      default: 'md',
    },
    onCopy: {
      type: Function as PropType<((code: string) => void) | undefined>,
      required: false,
    },
    onCopyFailed: {
      type: Function as PropType<((code: string) => void) | undefined>,
      required: false,
    },
    idSeed: { type: String, required: false },
  },
  setup(props, { slots }) {
    const outcome = ref<CopyOutcome>(COPY_IDLE_OUTCOME);

    const handleCopy = (): void => {
      void (async () => {
        const ok = await writeTextToClipboard(props.code);
        if (ok) {
          outcome.value = copySucceededOutcome();
          props.onCopy?.(props.code);
          return;
        }
        outcome.value = copyFailedOutcome();
        props.onCopyFailed?.(props.code);
      })();
    };

    return () => {
      const padding = props.size === 'sm' ? '2px 8px' : '4px 10px';
      const fontSize = props.size === 'sm' ? '11px' : '12px';
      const visibleContent = renderDefaultSlot(slots);
      const ids = resolveCopyableCodeIds(
        props.idSeed ??
          `facetheory-stitch-copyable-code-${stableIdSuffix(props.code)}`,
      );
      const state = outcome.value;

      return h(
        'span',
        {
          class: 'facetheory-stitch-copyable-code',
          'data-copy-state': state.ok
            ? 'copied'
            : state.showFallback
              ? 'failed'
              : 'idle',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '6px',
            padding,
            fontSize,
            fontFamily:
              'var(--stitch-font-label, ui-monospace, SFMono-Regular, Menlo, monospace)',
            color: 'var(--stitch-color-on-surface, #131b2e)',
            background: 'var(--stitch-color-surface-container-low, #f2f3ff)',
            borderRadius: 'var(--stitch-radius-md, 8px)',
            maxWidth: '100%',
          },
        },
        [
          h(
            'code',
            {
              id: ids.codeId,
              class: 'facetheory-stitch-copyable-code-value',
              style: {
                fontFamily: 'inherit',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0,
              },
            },
            visibleContent.length > 0 ? visibleContent : props.code,
          ),
          h(
            'button',
            {
              id: ids.buttonId,
              type: 'button',
              'aria-label': props.copyLabel,
              'aria-describedby':
                state.message === '' ? undefined : ids.statusId,
              class: 'facetheory-stitch-copyable-code-button',
              onClick: handleCopy,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '2px 6px',
                fontSize: '11px',
                fontWeight: 600,
                color: 'var(--stitch-color-on-surface-variant, #464553)',
                background: 'transparent',
                border: 'none',
                borderRadius: '6px',
                cursor: 'pointer',
              },
            },
            state.replacedLabel ? COPY_SUCCESS_MESSAGE : props.copyLabel,
          ),
          h(
            'span',
            {
              id: ids.statusId,
              class: COPY_STATUS_REGION_CLASS,
              role: 'status',
              'aria-live': 'polite',
              'aria-atomic': 'true',
              style: {
                position: 'absolute',
                width: '1px',
                height: '1px',
                padding: 0,
                margin: '-1px',
                overflow: 'hidden',
                clip: 'rect(0, 0, 0, 0)',
                whiteSpace: 'nowrap',
                border: 0,
              },
            },
            state.message,
          ),
          state.showFallback
            ? h(
                'span',
                {
                  id: ids.fallbackId,
                  class: COPY_FALLBACK_CLASS,
                  'data-copy-fallback': 'true',
                  style: {
                    flexBasis: '100%',
                    display: 'block',
                    marginTop: '4px',
                  },
                },
                [
                  h(
                    'span',
                    {
                      class:
                        'facetheory-stitch-copyable-code-fallback-label',
                      style: {
                        display: 'block',
                        fontSize: '11px',
                        fontWeight: 600,
                      },
                    },
                    COPY_FALLBACK_LABEL,
                  ),
                  h(
                    'code',
                    {
                      class:
                        'facetheory-stitch-copyable-code-fallback-value',
                      style: {
                        display: 'block',
                        fontFamily: 'inherit',
                        whiteSpace: 'pre-wrap',
                        overflowWrap: 'anywhere',
                        overflow: 'visible',
                        textOverflow: 'clip',
                        userSelect: 'all',
                      },
                    },
                    props.code,
                  ),
                ],
              )
            : null,
        ],
      );
    };
  },
});
