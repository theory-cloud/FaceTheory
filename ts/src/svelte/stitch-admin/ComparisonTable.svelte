<script lang="ts">
  import type { Snippet } from 'svelte';

  import {
    comparisonTableTextEquivalent,
    resolveComparisonTable,
  } from '../../stitch-admin/comparison-types.js';
  import type { ComparisonTable as ComparisonTableData } from '../../stitch-admin/comparison-types.js';

  let {
    table,
    textEquivalent = undefined,
    class: className = '',
  }: {
    table: ComparisonTableData;
    textEquivalent?: Snippet;
    class?: string;
  } = $props();

  const resolved = $derived(resolveComparisonTable(table));
  const captionId = $derived(`${table.tableId}-caption`);
  const baselineId = $derived(`${table.tableId}-baseline`);
  const derivedTextEquivalent = $derived(
    table.textEquivalent ?? comparisonTableTextEquivalent(resolved),
  );
</script>

<section
  class={['facetheory-stitch-comparison', className].filter(Boolean).join(' ')}
  data-comparison-table={table.tableId}
  data-zero-baseline={resolved.zeroBaseline ? 'true' : 'false'}
  data-unknown-cell-count={String(resolved.unknownCellCount)}
  aria-describedby={baselineId}
>
  <table
    class="facetheory-stitch-comparison-table"
    aria-labelledby={captionId}
    style="width:100%;border-collapse:collapse;font-size:13px;"
  >
    <caption
      id={captionId}
      class="facetheory-stitch-comparison-caption"
      style="text-align:left;font-weight:600;padding-bottom:6px;"
    >
      {resolved.caption}
    </caption>
    <thead>
      <tr>
        <td
          class="facetheory-stitch-comparison-corner"
          style="padding:8px 10px;"
        ></td>
        {#each resolved.columns as column (column.key)}
          <th
            scope="col"
            class="facetheory-stitch-comparison-column-header"
            data-comparison-column={column.key}
            style="text-align:left;padding:8px 10px;"
          >
            {column.label}
            {#if column.description !== undefined}
              <span
                style="display:block;font-size:12px;font-weight:400;color:var(--stitch-color-on-surface-variant, #464553);"
                >{column.description}</span
              >
            {/if}
          </th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each resolved.rows as row (row.key)}
        <tr
          class="facetheory-stitch-comparison-row"
          data-comparison-row={row.key}
        >
          <th
            scope="row"
            class="facetheory-stitch-comparison-row-header"
            style="text-align:left;padding:8px 10px;font-weight:600;"
          >
            {row.label}
            {#if row.note !== undefined}
              <span
                style="display:block;font-size:12px;font-weight:400;color:var(--stitch-color-on-surface-variant, #464553);"
                >{row.note}</span
              >
            {/if}
          </th>
          {#each row.cells as cell (cell.columnKey)}
            <td
              class="facetheory-stitch-comparison-cell"
              data-comparison-cell={cell.columnKey}
              data-cell-unknown={cell.unknown ? 'true' : 'false'}
              style="padding:8px 10px;text-align:left;vertical-align:top;border-top:1px solid var(--stitch-color-outline-variant, #c8c4d5);"
            >
              {cell.text}
              {#if cell.unit !== undefined}
                <span class="facetheory-stitch-comparison-unit"> {cell.unit}</span>
              {/if}
              {#if cell.basis !== undefined}
                <span
                  class="facetheory-stitch-comparison-basis"
                  style="display:block;font-size:12px;color:var(--stitch-color-on-surface-variant, #464553);"
                  >{cell.basis}</span
                >
              {/if}
            </td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>

  <p
    id={baselineId}
    class="facetheory-stitch-comparison-baseline"
    style="margin:6px 0 0;font-size:12px;color:var(--stitch-color-on-surface-variant, #464553);"
  >
    {resolved.baselineLabel}
  </p>

  {#if textEquivalent !== undefined}
    <p
      class="facetheory-stitch-comparison-text-equivalent"
      data-comparison-text-equivalent="true"
      style="margin:6px 0 0;font-size:12px;white-space:pre-line;color:var(--stitch-color-on-surface-variant, #464553);"
    >
      {@render textEquivalent()}
    </p>
  {:else}
    <p
      class="facetheory-stitch-comparison-text-equivalent"
      data-comparison-text-equivalent="true"
      style="margin:6px 0 0;font-size:12px;white-space:pre-line;color:var(--stitch-color-on-surface-variant, #464553);"
    >
      {derivedTextEquivalent}
    </p>
  {/if}
</section>
