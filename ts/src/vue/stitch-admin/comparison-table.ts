import { defineComponent, h } from 'vue';
import type { PropType, VNodeChild } from 'vue';

import {
  comparisonTableTextEquivalent,
  resolveComparisonTable,
} from '../../stitch-admin/comparison-types.js';
import type {
  ComparisonTable as ComparisonTableData,
  ResolvedComparisonCell,
} from '../../stitch-admin/comparison-types.js';
import { vnodeChildProp } from '../stitch-common.js';

function renderCell(cell: ResolvedComparisonCell): VNodeChild {
  return h(
    'td',
    {
      key: cell.columnKey,
      class: 'facetheory-stitch-comparison-cell',
      'data-comparison-cell': cell.columnKey,
      'data-cell-unknown': cell.unknown ? 'true' : 'false',
    },
    [
      cell.text,
      cell.unit === undefined
        ? null
        : h('span', { class: 'facetheory-stitch-comparison-unit' }, ` ${cell.unit}`),
      cell.basis === undefined
        ? null
        : h('span', { class: 'facetheory-stitch-comparison-basis' }, cell.basis),
    ],
  );
}

/**
 * Comparison table (pattern G9) — Vue adapter. Mirrors the React adapter: a
 * real `<table>` with `<caption>`, `<th scope="col">` per column and
 * `<th scope="row">` per axis, per-cell unit/basis, a baseline statement and
 * the plain-text equivalent.
 */
export const ComparisonTable = defineComponent({
  name: 'FaceTheoryVueComparisonTable',
  props: {
    table: { type: Object as PropType<ComparisonTableData>, required: true },
    textEquivalent: vnodeChildProp,
    class: { type: String, required: false },
  },
  setup(props, { slots }) {
    return () => {
      const table = props.table;
      const resolved = resolveComparisonTable(table);
      const captionId = `${table.tableId}-caption`;
      const baselineId = `${table.tableId}-baseline`;
      const textEquivalent =
        props.textEquivalent ??
        slots.textEquivalent?.() ??
        table.textEquivalent ??
        comparisonTableTextEquivalent(resolved);

      return h(
        'section',
        {
          class: ['facetheory-stitch-comparison', props.class].filter(Boolean).join(' '),
          'data-comparison-table': table.tableId,
          'data-zero-baseline': resolved.zeroBaseline ? 'true' : 'false',
          'data-unknown-cell-count': String(resolved.unknownCellCount),
          'aria-describedby': baselineId,
        },
        [
          h(
            'table',
            {
              class: 'facetheory-stitch-comparison-table',
              'aria-labelledby': captionId,
            },
            [
              h(
                'caption',
                { id: captionId, class: 'facetheory-stitch-comparison-caption' },
                resolved.caption,
              ),
              h('thead', null, [
                h('tr', null, [
                  h('td', { class: 'facetheory-stitch-comparison-corner' }),
                  ...resolved.columns.map((column) =>
                    h(
                      'th',
                      {
                        key: column.key,
                        scope: 'col',
                        class: 'facetheory-stitch-comparison-column-header',
                        'data-comparison-column': column.key,
                      },
                      [
                        column.label,
                        column.description === undefined
                          ? null
                          : h('span', null, column.description),
                      ],
                    ),
                  ),
                ]),
              ]),
              h(
                'tbody',
                null,
                resolved.rows.map((row) =>
                  h(
                    'tr',
                    {
                      key: row.key,
                      class: 'facetheory-stitch-comparison-row',
                      'data-comparison-row': row.key,
                    },
                    [
                      h(
                        'th',
                        {
                          scope: 'row',
                          class: 'facetheory-stitch-comparison-row-header',
                        },
                        [
                          row.label,
                          row.note === undefined ? null : h('span', null, row.note),
                        ],
                      ),
                      ...row.cells.map(renderCell),
                    ],
                  ),
                ),
              ),
            ],
          ),
          h(
            'p',
            {
              id: baselineId,
              class: 'facetheory-stitch-comparison-baseline',
            },
            resolved.baselineLabel,
          ),
          textEquivalent === undefined || textEquivalent === null
            ? null
            : h(
                'p',
                {
                  class: 'facetheory-stitch-comparison-text-equivalent',
                  'data-comparison-text-equivalent': 'true',
                },
                textEquivalent,
              ),
        ],
      );
    };
  },
});
