// Vite's browser entry, outside the Renderer TypeScript project.
//
// Tarness-local implementation of the upstream `auto-graph` trio. The upstream
// copies live in a vendor submodule absent from the published omp-studio tree,
// so table analysis, chart planning and SVG rendering are re-implemented here
// behind the same opaque public surface declared in vendor-primitives.d.ts.

interface NumericColumn {
  readonly name: string;
  readonly values: ReadonlyArray<number | null>;
}

interface TableAnalysis {
  readonly labels: readonly string[];
  readonly columns: readonly NumericColumn[];
}

interface ChartPlan {
  readonly kind: "bar" | "line";
}

interface ChartSpec {
  readonly kind: "bar" | "line";
  readonly labels: readonly string[];
  readonly series: ReadonlyArray<{ readonly name: string; readonly values: ReadonlyArray<number | null> }>;
  readonly min: number;
  readonly max: number;
}

const PALETTE = ["#4f8cff", "#3ecf8e", "#f5a524", "#a855f7", "#ef4444", "#22d3ee", "#f472b6", "#94a3b8"];

function numeric(cell: string): number | null {
  const trimmed = cell.trim().replaceAll(",", "");
  if (trimmed === "" || trimmed === "-" || trimmed === "—") return null;
  // Cells such as "10 ms", "$4.5" or "12%" carry a unit; the leading number is the value.
  const match = /^[-+]?(?:\d+\.?\d*|\.\d+)/.exec(trimmed.replace(/^[$€£¥]/, ""));
  if (!match) return null;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : null;
}

export function analyzeTable(header: readonly string[], rows: readonly (readonly string[])[]): TableAnalysis {
  const labels = rows.map((row, index) => (row[0]?.trim() || String(index + 1)).slice(0, 64));
  const columns: NumericColumn[] = [];
  for (let column = 1; column < header.length; column += 1) {
    const values = rows.map(row => numeric(row[column] ?? ""));
    if (values.filter(value => value !== null).length >= 2)
      columns.push({ name: (header[column] ?? `#${column + 1}`).slice(0, 64), values });
  }
  return { labels, columns };
}

export function planChart(table: TableAnalysis): ChartPlan | undefined {
  if (!table.columns.length || table.labels.length < 2) return;
  return { kind: table.labels.length <= 12 ? "bar" : "line" };
}

export function buildChart(table: TableAnalysis, plan: ChartPlan): ChartSpec | undefined {
  const series = table.columns.map(column => ({ name: column.name, values: column.values }));
  const finite = series.flatMap(entry => entry.values.filter((value): value is number => value !== null));
  if (!finite.length) return;
  return {
    kind: plan.kind,
    labels: table.labels,
    series,
    min: Math.min(0, ...finite),
    max: Math.max(...finite),
  };
}

export function worthCharting(spec: ChartSpec): boolean {
  return spec.series.length > 0 && spec.labels.length >= 2 && spec.max !== spec.min;
}

function escape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function renderChartSvg(spec: ChartSpec): string {
  const width = 720;
  const height = 400;
  const pad = { top: 40, right: 24, bottom: 52, left: 56 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const span = spec.max - spec.min || 1;
  const y = (value: number) => pad.top + plotHeight - ((value - spec.min) / span) * plotHeight;
  const step = plotWidth / spec.labels.length;
  const parts: string[] = [];
  // Value axis: four gridlines with labels.
  for (let tick = 0; tick <= 4; tick += 1) {
    const value = spec.min + (span * tick) / 4;
    const top = y(value);
    parts.push(`<line x1="${pad.left}" y1="${top.toFixed(1)}" x2="${width - pad.right}" y2="${top.toFixed(1)}" stroke="#e5e7eb" stroke-width="1"/>`);
    parts.push(`<text x="${pad.left - 8}" y="${(top + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="#6b7280">${escape(String(Math.round(value * 100) / 100))}</text>`);
  }
  const labelEvery = Math.ceil(spec.labels.length / 10);
  spec.labels.forEach((label, index) => {
    if (index % labelEvery) return;
    const x = pad.left + step * (index + 0.5);
    parts.push(`<text x="${x.toFixed(1)}" y="${height - pad.bottom + 20}" text-anchor="middle" font-size="12" fill="#6b7280">${escape(label)}</text>`);
  });
  if (spec.kind === "bar") {
    const group = step * 0.8;
    const barWidth = group / spec.series.length;
    spec.series.forEach((series, seriesIndex) => series.values.forEach((value, index) => {
      if (value === null) return;
      const x = pad.left + step * index + step * 0.1 + barWidth * seriesIndex;
      const top = y(value);
      const barHeight = Math.max(1, y(spec.min) - top);
      parts.push(`<rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" fill="${PALETTE[seriesIndex % PALETTE.length]}"/>`);
    }));
  } else {
    spec.series.forEach((series, seriesIndex) => {
      const points: string[] = [];
      series.values.forEach((value, index) => {
        if (value === null) return;
        points.push(`${(pad.left + step * (index + 0.5)).toFixed(1)},${y(value).toFixed(1)}`);
      });
      if (points.length < 2) return;
      parts.push(`<polyline points="${points.join(" ")}" fill="none" stroke="${PALETTE[seriesIndex % PALETTE.length]}" stroke-width="2"/>`);
    });
  }
  const legend = spec.series
    .map((series, index) => `<rect x="${pad.left + index * 160}" y="${height - 22}" width="10" height="10" fill="${PALETTE[index % PALETTE.length]}"/><text x="${pad.left + index * 160 + 16}" y="${height - 12}" font-size="12" fill="#374151">${escape(series.name)}</text>`)
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(`Chart: ${spec.series.map(series => series.name).join(", ")}`)}">${parts.join("")}${legend}</svg>`;
}
