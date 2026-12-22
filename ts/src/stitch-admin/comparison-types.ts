/**
 * Framework-neutral types for the `ComparisonTable` primitive (G9: two or more
 * options or versions side by side on shared axes, with units, a zero baseline
 * and a real table equivalent).
 *
 * Trust boundary:
 *
 *   - Presentational only. The host computes every number, unit and basis; the
 *     primitive never sums, normalizes, rates, or invents a value. An unknown
 *     cell renders the caller's "not established" label — never a zero.
 *   - The diff/reconcile primitives (`WizardReconcileSummary`) are unchanged:
 *     they answer "what changed", this answers "how do these compare".
 *   - A real `<table>` is the accessible structure: one `<th scope="col">` per
 *     column and one `<th scope="row">` per axis, so a screen reader announces
 *     "row, column, value" in a fixed order. `textEquivalent` documents the
 *     plain-text reading for consumers who cannot render the table.
 */

/** Default label for a cell the host could not establish. */
export const COMPARISON_UNKNOWN_LABEL = 'not established';

/** One compared option/version (a table column). */
export interface ComparisonColumn {
  /** Stable key referenced by cell values. */
  key: string;
  /** Column header label, e.g. "Current release". */
  label: string;
  /** Optional short description rendered under the header label. */
  description?: string | undefined;
}

/** A single cell value. */
export interface ComparisonCell {
  /**
   * Caller-supplied display value. `null` (or a missing cell) means the value
   * was not established and the primitive renders `unknownLabel`.
   */
  value: string | number | null | undefined;
  /** Optional per-cell unit override (e.g. "MB", "requests/min"). */
  unit?: string | undefined;
  /** Optional per-cell basis (e.g. "p50 over 24h", "list price"). */
  basis?: string | undefined;
}

/** One shared axis (a table row). */
export interface ComparisonRow {
  /** Stable key for the axis. */
  key: string;
  /** Row header label, e.g. "Monthly cost". */
  label: string;
  /** Unit shared by this row's cells. */
  unit?: string | undefined;
  /** Basis shared by this row's cells (e.g. "us-east-1 list price"). */
  basis?: string | undefined;
  /** Optional qualifying note rendered with the row header. */
  note?: string | undefined;
  /** Cell values keyed by `ComparisonColumn.key`. */
  cells: Readonly<Record<string, ComparisonCell | null | undefined>>;
}

export interface ComparisonTable {
  /** Stable id seed for the table and its caption. */
  tableId: string;
  /** Table caption — the accessible name of the table. */
  caption: string;
  /** Two or more compared columns. */
  columns: readonly ComparisonColumn[];
  /** Shared row axes. */
  rows: readonly ComparisonRow[];
  /**
   * True when the compared values are measured from zero. Consumers rendering
   * a bar/visual comparison must not truncate the axis when this is true; the
   * table itself always states the baseline in text.
   */
  zeroBaseline: boolean;
  /**
   * Plain-text equivalent of the table, for consumers that cannot render a
   * table. Required when any cell is unknown so the "not established" fact is
   * never lost.
   */
  textEquivalent?: string | undefined;
  /** Label for cells whose value was not established. */
  unknownLabel?: string | undefined;
}

/** A resolved cell ready to render. */
export interface ResolvedComparisonCell {
  columnKey: string;
  /** Text to render: the value, or `unknownLabel` when not established. */
  text: string;
  /** True when the value was not established. */
  unknown: boolean;
  /** Unit shown with the cell (cell override, then row unit). */
  unit?: string;
  /** Basis shown with the cell (cell override, then row basis). */
  basis?: string;
}

export interface ResolvedComparisonRow {
  key: string;
  label: string;
  note?: string;
  cells: ResolvedComparisonCell[];
}

export interface ResolvedComparisonTable {
  caption: string;
  columns: readonly ComparisonColumn[];
  rows: ResolvedComparisonRow[];
  zeroBaseline: boolean;
  /** Human-readable baseline statement, e.g. "Values are measured from zero." */
  baselineLabel: string;
  /** Count of cells that were not established. */
  unknownCellCount: number;
}

/**
 * Resolves the rendered contract for a comparison table. Pure and
 * deterministic: the same input always produces the same output, which is what
 * makes SSR output and hydrated DOM agree.
 */
export function resolveComparisonTable(
  table: ComparisonTable,
): ResolvedComparisonTable {
  const unknownLabel = table.unknownLabel ?? COMPARISON_UNKNOWN_LABEL;
  let unknownCellCount = 0;

  const rows: ResolvedComparisonRow[] = table.rows.map((row) => ({
    cells: table.columns.map((column) => {
      const cell = normalizeComparisonCell(row.cells[column.key]);
      const unknown = cell.value === null || cell.value === undefined;
      if (unknown) unknownCellCount += 1;
      const resolved: ResolvedComparisonCell = {
        columnKey: column.key,
        text: unknown ? unknownLabel : String(cell.value),
        unknown,
      };
      const unit = cell.unit ?? row.unit;
      const basis = cell.basis ?? row.basis;
      if (unit !== undefined) resolved.unit = unit;
      if (basis !== undefined) resolved.basis = basis;
      return resolved;
    }),
    key: row.key,
    label: row.label,
  }));

  for (const [index, row] of table.rows.entries()) {
    const note = row.note;
    const resolvedRow = rows[index];
    if (note !== undefined && resolvedRow !== undefined) resolvedRow.note = note;
  }

  return {
    baselineLabel:
      table.zeroBaseline === true
        ? 'Values are measured from zero.'
        : 'Values are not measured from zero; read each unit and basis.',
    caption: table.caption,
    columns: table.columns,
    rows,
    unknownCellCount,
    zeroBaseline: table.zeroBaseline,
  };
}

/** Human-readable plain-text equivalent derived from the resolved table. */
export function comparisonTableTextEquivalent(
  resolved: ResolvedComparisonTable,
): string {
  const lines: string[] = [resolved.caption];
  for (const row of resolved.rows) {
    const parts = row.cells.map((cell) => {
      const unit = cell.unit === undefined ? '' : ` ${cell.unit}`;
      const basis = cell.basis === undefined ? '' : ` (${cell.basis})`;
      return `${cell.columnKey}=${cell.text}${unit}${basis}`;
    });
    lines.push(`${row.label}: ${parts.join('; ')}`);
  }
  lines.push(resolved.baselineLabel);
  return lines.join('\n');
}

function normalizeComparisonCell(
  cell: ComparisonCell | null | undefined,
): ComparisonCell {
  if (cell === null || cell === undefined) return { value: null };
  return cell;
}
