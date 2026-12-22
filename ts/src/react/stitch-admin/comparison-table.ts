import * as React from 'react';

import {
  comparisonTableTextEquivalent,
  resolveComparisonTable,
} from '../../stitch-admin/comparison-types.js';
import type {
  ComparisonTable as ComparisonTableData,
  ResolvedComparisonCell,
} from '../../stitch-admin/comparison-types.js';

const h = React.createElement;

export interface ComparisonTableProps {
  table: ComparisonTableData;
  /** Overrides the table's own `textEquivalent` when supplied. */
  textEquivalent?: React.ReactNode;
  className?: string;
}

function renderCell(cell: ResolvedComparisonCell): React.ReactElement {
  return h(
    'td',
    {
      key: cell.columnKey,
      className: 'facetheory-stitch-comparison-cell',
      'data-comparison-cell': cell.columnKey,
      'data-cell-unknown': cell.unknown ? 'true' : 'false',
      style: {
        padding: '8px 10px',
        textAlign: 'left',
        verticalAlign: 'top',
        borderTop: '1px solid var(--stitch-color-outline-variant, #c8c4d5)',
        color: cell.unknown
          ? 'var(--stitch-color-on-surface-variant, #464553)'
          : 'var(--stitch-color-on-surface, #131b2e)',
        fontStyle: cell.unknown ? 'italic' : 'normal',
      },
    },
    cell.text,
    cell.unit === undefined
      ? null
      : h('span', { className: 'facetheory-stitch-comparison-unit' }, ` ${cell.unit}`),
    cell.basis === undefined
      ? null
      : h(
          'span',
          {
            className: 'facetheory-stitch-comparison-basis',
            style: {
              display: 'block',
              fontSize: '12px',
              color: 'var(--stitch-color-on-surface-variant, #464553)',
            },
          },
          cell.basis,
        ),
  );
}

/**
 * Comparison table (pattern G9) — React adapter.
 *
 * Two or more columns compared on shared row axes, as a real `<table>`: one
 * `<th scope="col">` per column, one `<th scope="row">` per axis, plus a
 * `<caption>` that names the table and a text baseline statement. Every cell
 * carries its unit and basis; a cell the host could not establish renders the
 * not-established label rather than a zero. The plain-text equivalent is
 * rendered alongside so the comparison survives without table layout.
 */
export function ComparisonTable(props: ComparisonTableProps): React.ReactElement {
  const { table, className } = props;
  const resolved = resolveComparisonTable(table);
  const captionId = `${table.tableId}-caption`;
  const baselineId = `${table.tableId}-baseline`;
  const textEquivalent =
    props.textEquivalent ?? table.textEquivalent ?? comparisonTableTextEquivalent(resolved);

  return h(
    'section',
    {
      className: ['facetheory-stitch-comparison', className].filter(Boolean).join(' '),
      'data-comparison-table': table.tableId,
      'data-zero-baseline': resolved.zeroBaseline ? 'true' : 'false',
      'data-unknown-cell-count': String(resolved.unknownCellCount),
      'aria-describedby': baselineId,
    },
    h(
      'table',
      {
        className: 'facetheory-stitch-comparison-table',
        'aria-labelledby': captionId,
        style: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
      },
      h(
        'caption',
        {
          id: captionId,
          className: 'facetheory-stitch-comparison-caption',
          style: { textAlign: 'left', fontWeight: 600, paddingBottom: '6px' },
        },
        resolved.caption,
      ),
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('td', {
            className: 'facetheory-stitch-comparison-corner',
            style: { padding: '8px 10px' },
          }),
          resolved.columns.map((column) =>
            h(
              'th',
              {
                key: column.key,
                scope: 'col',
                className: 'facetheory-stitch-comparison-column-header',
                'data-comparison-column': column.key,
                style: { textAlign: 'left', padding: '8px 10px' },
              },
              column.label,
              column.description === undefined
                ? null
                : h(
                    'span',
                    {
                      style: {
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 400,
                        color: 'var(--stitch-color-on-surface-variant, #464553)',
                      },
                    },
                    column.description,
                  ),
            ),
          ),
        ),
      ),
      h(
        'tbody',
        null,
        resolved.rows.map((row) =>
          h(
            'tr',
            { key: row.key, className: 'facetheory-stitch-comparison-row', 'data-comparison-row': row.key },
            h(
              'th',
              {
                scope: 'row',
                className: 'facetheory-stitch-comparison-row-header',
                style: { textAlign: 'left', padding: '8px 10px', fontWeight: 600 },
              },
              row.label,
              row.note === undefined
                ? null
                : h(
                    'span',
                    {
                      style: {
                        display: 'block',
                        fontSize: '12px',
                        fontWeight: 400,
                        color: 'var(--stitch-color-on-surface-variant, #464553)',
                      },
                    },
                    row.note,
                  ),
            ),
            row.cells.map(renderCell),
          ),
        ),
      ),
    ),
    h(
      'p',
      {
        id: baselineId,
        className: 'facetheory-stitch-comparison-baseline',
        style: {
          margin: '6px 0 0',
          fontSize: '12px',
          color: 'var(--stitch-color-on-surface-variant, #464553)',
        },
      },
      resolved.baselineLabel,
    ),
    textEquivalent === undefined || textEquivalent === null
      ? null
      : h(
          'p',
          {
            className: 'facetheory-stitch-comparison-text-equivalent',
            'data-comparison-text-equivalent': 'true',
            style: {
              margin: '6px 0 0',
              fontSize: '12px',
              whiteSpace: 'pre-line',
              color: 'var(--stitch-color-on-surface-variant, #464553)',
            },
          },
          textEquivalent as React.ReactNode,
        ),
  );
}
