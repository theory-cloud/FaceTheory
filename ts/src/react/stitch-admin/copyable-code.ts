import * as React from 'react';

import { stableIdSuffix } from '../../responsive-primitives/index.js';
import {
  COPY_FALLBACK_CLASS,
  COPY_FALLBACK_LABEL,
  COPY_IDLE_OUTCOME,
  COPY_STATUS_REGION_CLASS,
  copyFailedOutcome,
  copySucceededOutcome,
  resolveCopyableCodeIds,
  writeTextToClipboard,
} from '../../stitch-admin/copyable-code-types.js';
import type { CopyOutcome } from '../../stitch-admin/copyable-code-types.js';

const h = React.createElement;

export interface CopyableCodeProps {
  /**
   * The literal string that will be copied to the clipboard. Also used as
   * the default visible content when `children` is omitted.
   */
  code: string;
  /**
   * Override the rendered content while keeping `code` as the copy payload.
   * Useful when the visible form is highlighted (e.g. masked tenant ID) and
   * the copied form is the raw value.
   */
  children?: React.ReactNode;
  /** Accessible label for the copy button. Default "Copy". */
  copyLabel?: string;
  /** `md` is the default; `sm` tightens padding for dense table cells. */
  size?: 'sm' | 'md';
  /**
   * Fires after the clipboard write resolves. Consumers wire this to
   * analytics or optimistic UI; the button handles the actual copy.
   */
  onCopy?: (code: string) => void;
  /**
   * Fires after the clipboard write rejects (permission denied, insecure
   * context, unfocused document). The primitive has already revealed the
   * selectable fallback and announced the failure politely.
   */
  onCopyFailed?: (code: string) => void;
  /** Deterministic id seed for the status region and the fallback node. */
  idSeed?: string;
}

/**
 * Monospace code chip with an inline copy button (pattern G5).
 *
 * The clipboard write is awaited: on success the button label is replaced with
 * "Copied" and announced once through the single polite status region; on
 * failure (or a missing clipboard API) a selectable surface with the raw text
 * appears — never truncated with an ellipsis — and the failure is announced
 * once. Focus is never moved onto the status region: the button keeps focus
 * while the region announces.
 *
 * The success copy says "Copied", never "Connected": a clipboard write is not
 * evidence that anything was established.
 */
export function CopyableCode(props: CopyableCodeProps): React.ReactElement {
  const {
    code,
    children,
    copyLabel = 'Copy',
    size = 'md',
    onCopy,
    onCopyFailed,
    idSeed,
  } = props;
  const [outcome, setOutcome] = React.useState<CopyOutcome>(COPY_IDLE_OUTCOME);

  const ids = resolveCopyableCodeIds(
    idSeed ?? `facetheory-stitch-copyable-code-${stableIdSuffix(code)}`,
  );
  const padding = size === 'sm' ? '2px 8px' : '4px 10px';
  const fontSize = size === 'sm' ? '11px' : '12px';

  const handleCopy = (): void => {
    void (async () => {
      const ok = await writeTextToClipboard(code);
      if (ok) {
        setOutcome(copySucceededOutcome());
        onCopy?.(code);
        return;
      }
      setOutcome(copyFailedOutcome());
      onCopyFailed?.(code);
    })();
  };

  return h(
    'span',
    {
      className: 'facetheory-stitch-copyable-code',
      'data-copy-state': outcome.ok
        ? 'copied'
        : outcome.showFallback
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
    h(
      'code',
      {
        id: ids.codeId,
        className: 'facetheory-stitch-copyable-code-value',
        style: {
          fontFamily: 'inherit',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          minWidth: 0,
        },
      },
      children ?? code,
    ),
    h(
      'button',
      {
        id: ids.buttonId,
        type: 'button',
        'aria-label': copyLabel,
        'aria-describedby': outcome.message === '' ? undefined : ids.statusId,
        className: 'facetheory-stitch-copyable-code-button',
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
        onClick: handleCopy,
      },
      outcome.replacedLabel ? copySucceededOutcome().message : copyLabel,
    ),
    // The single polite status region of the primitive. Nothing focuses it.
    h(
      'span',
      {
        id: ids.statusId,
        className: COPY_STATUS_REGION_CLASS,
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
      outcome.message,
    ),
    outcome.showFallback
      ? h(
          'span',
          {
            id: ids.fallbackId,
            className: COPY_FALLBACK_CLASS,
            'data-copy-fallback': 'true',
            style: {
              flexBasis: '100%',
              display: 'block',
              marginTop: '4px',
            },
          },
          h(
            'span',
            {
              className: 'facetheory-stitch-copyable-code-fallback-label',
              style: { display: 'block', fontSize: '11px', fontWeight: 600 },
            },
            COPY_FALLBACK_LABEL,
          ),
          h(
            'code',
            {
              className: 'facetheory-stitch-copyable-code-fallback-value',
              style: {
                display: 'block',
                fontFamily: 'inherit',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                // The fallback surface must never truncate: the person needs the
                // whole value to select it by hand.
                overflow: 'visible',
                textOverflow: 'clip',
                userSelect: 'all',
              },
            },
            code,
          ),
        )
      : null,
  );
}
