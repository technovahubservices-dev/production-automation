import React from "react";
import {
  Activity,
  ArrowRight,
  AlertCircle,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Database,
  FileSpreadsheet,
  Layers3,
  ListFilter,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const formatter = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const shortFormatter = new Intl.NumberFormat("en-IN", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const scientificFormatter = new Intl.NumberFormat("en-IN", {
  notation: "scientific",
  maximumFractionDigits: 2,
});
export const number = (value) => formatter.format(value);
export const dateTime = (value) =>
  new Date(value).toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  });
const palette = [
  "#1868d7",
  "#0b9c79",
  "#7055c5",
  "#d98715",
  "#ce5367",
  "#41849b",
];
const blankFilter = { filterColumn: "", op: "eq", value: "" };
const chartHelp = {
  trend: "Records by month",
  distribution: "Numeric value ranges",
  frequency: "Most frequent values",
};

function cellValue(value, column) {
  if (value == null) return "—";
  if (typeof value === "number") return number(value);
  if (column?.type === "date") {
    const date = new Date(value);
    if (Number.isFinite(+date)) {
      const options = { dateStyle: "medium", timeZone: "UTC" };
      if (date.toISOString().slice(11) !== "00:00:00.000Z")
        options.timeStyle = "medium";
      return date.toLocaleString("en-IN", options);
    }
  }
  return String(value);
}

export function worksheetColumns(sheet) {
  const columns = sheet?.columns || [];
  const numeric = columns.find(
    (column) => column.type === "number" && column.numericCount,
  );
  const date = columns.find(
    (column) => column.type === "date" && column.dateMin,
  );
  const categories = columns.filter(
    (column) =>
      ["text", "boolean", "mixed"].includes(column.type) && column.distinct > 0,
  );
  const category =
    categories.find((column) =>
      /\b(line|shift|product|station|department|category|region|status|machine|team|reason)\b/i.test(
        column.label,
      ),
    ) ||
    categories.find((column) => column.distinct < sheet.rowCount) ||
    categories[0];
  return { numeric, date, category };
}

function productionColumn(sheet) {
  return sheet?.columns.find(
    (column) =>
      column.type === "number" &&
      column.numericCount > 0 &&
      column.min >= 0 &&
      /^(?:production quantity|produced quantity|(?:units|pieces|pairs) produced|(?:good|rejected) (?:units|pieces|pairs)|(?:good|reject(?:ed)?) output (?:units|pieces|pairs))(?: (?:units|pieces|pairs))?$/.test(
        column.label
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim(),
      ),
  );
}

export function WorkbookKpis({ workbook, sheet, worksheetOnly = false }) {
  const scope = worksheetOnly ? [sheet] : workbook.sheets;
  const totals = scope.reduce(
    (total, current) => ({
      rows: total.rows + current.rowCount,
      cells: total.cells + current.rowCount * current.columnCount,
      missing: total.missing + current.missingCells,
      duplicates: total.duplicates + current.duplicateRows,
    }),
    { rows: 0, cells: 0, missing: 0, duplicates: 0 },
  );
  const production = productionColumn(sheet);
  const cards = [
    [
      worksheetOnly ? BarChart3 : Layers3,
      "blue",
      worksheetOnly ? "Columns" : "Worksheets",
      number(worksheetOnly ? sheet.columnCount : workbook.sheets.length),
      worksheetOnly ? "Detected headers" : "Across this workbook",
    ],
    [
      Database,
      "teal",
      worksheetOnly ? "Worksheet records" : "Total records",
      number(totals.rows),
      worksheetOnly ? "All rows on this sheet" : "Across all worksheets",
    ],
    [
      CheckCircle2,
      "green",
      "Data completeness",
      totals.cells
        ? `${number(100 * (1 - totals.missing / totals.cells))}%`
        : "—",
      `${number(totals.missing)} missing cells`,
    ],
    [
      Copy,
      "violet",
      "Duplicate records",
      number(totals.duplicates),
      worksheetOnly
        ? "Repeated rows on this sheet"
        : "Repeated rows within each sheet",
    ],
    production
      ? [
          Activity,
          "amber",
          production.label,
          number(production.sum),
          `Worksheet sum · ${number(production.numericCount)} numeric cells`,
        ]
      : worksheetOnly
        ? [
            Activity,
            "amber",
            "Numeric columns",
            number(
              sheet.columns.filter((column) => column.type === "number").length,
            ),
            "Columns with numeric values",
          ]
        : [
            BarChart3,
            "amber",
            "Worksheet records",
            sheet ? number(sheet.rowCount) : "—",
            sheet?.name || "Select a worksheet",
          ],
  ];
  return (
    <section
      className="kpi-grid"
      aria-label={
        worksheetOnly ? "Worksheet key metrics" : "Workbook key metrics"
      }
    >
      {cards.map(([Icon, tone, label, value, note]) => (
        <article className="kpi" key={label}>
          <div className="kpi-top">
            <span className={`metric-icon ${tone}`}>
              <Icon size={21} />
            </span>
            <h2>{label}</h2>
          </div>
          <strong title={value}>
            {value.length > 12 && production?.label === label
              ? scientificFormatter.format(production.sum)
              : value}
          </strong>
          <small title={note}>{note}</small>
        </article>
      ))}
    </section>
  );
}

export function WorksheetFilters({
  headingRef,
  sheet,
  search,
  onSearch,
  filters,
  onApply,
}) {
  const [draft, setDraft] = React.useState(() =>
    filters.length ? filters : [blankFilter],
  );
  function update(index, field, value) {
    setDraft((previous) =>
      previous.map((filter, i) =>
        i !== index
          ? filter
          : field === "filterColumn"
            ? { ...blankFilter, filterColumn: value }
            : { ...filter, [field]: value },
      ),
    );
  }
  const clear = () => {
    setDraft([blankFilter]);
    onSearch("");
    onApply([]);
  };
  return (
    <section className="panel filter-panel" aria-label="Worksheet filters">
      <div className="section-title">
        <h2 ref={headingRef} tabIndex={-1}>
          <ListFilter size={19} /> Filters
        </h2>
        <button className="text-button" onClick={clear}>
          Clear filters
        </button>
      </div>
      <label className="search-field">
        <Search size={18} />
        <input
          aria-label="Search worksheet"
          placeholder="Search this worksheet…"
          maxLength={160}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
      </label>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onApply(draft.filter((filter) => filter.filterColumn));
        }}
      >
        {draft.map((filter, index) => {
          const type = sheet.columns.find(
            (column) => column.key === filter.filterColumn,
          )?.type;
          const ordered = type === "number" || type === "date";
          const needsValue = filter.filterColumn && filter.op !== "missing";
          return (
            <div className="filter-row" key={index}>
              <select
                aria-label={`Filter column ${index + 1}`}
                value={filter.filterColumn}
                onChange={(e) => update(index, "filterColumn", e.target.value)}
              >
                <option value="">Select a column</option>
                {sheet.columns.map((column) => (
                  <option key={column.key} value={column.key}>
                    {column.label}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Filter operation ${index + 1}`}
                value={filter.op}
                disabled={!filter.filterColumn}
                onChange={(e) => update(index, "op", e.target.value)}
              >
                <option value="eq">Equals</option>
                {ordered && (
                  <>
                    <option value="gte">At least / after</option>
                    <option value="lte">At most / before</option>
                  </>
                )}
                <option value="missing">Is missing</option>
              </select>
              {type === "boolean" && needsValue ? (
                <select
                  aria-label={`Filter value ${index + 1}`}
                  value={filter.value}
                  required
                  onChange={(e) => update(index, "value", e.target.value)}
                >
                  <option value="">Select a value</option>
                  <option value="true">True</option>
                  <option value="false">False</option>
                </select>
              ) : (
                <input
                  aria-label={`Filter value ${index + 1}`}
                  placeholder={type === "date" ? "YYYY-MM-DD" : "Filter value"}
                  type={type === "number" ? "number" : "text"}
                  step={type === "number" ? "any" : undefined}
                  disabled={!needsValue}
                  required={!!needsValue && ordered}
                  maxLength={160}
                  value={filter.value}
                  onChange={(e) => update(index, "value", e.target.value)}
                />
              )}
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove filter ${index + 1}`}
                disabled={draft.length === 1}
                onClick={() =>
                  setDraft((previous) => previous.filter((_, i) => i !== index))
                }
              >
                <X size={18} />
              </button>
            </div>
          );
        })}
        <div className="filter-actions">
          <button
            type="button"
            className="secondary"
            disabled={draft.length >= 5 || !sheet.columns.length}
            onClick={() => setDraft([...draft, blankFilter])}
          >
            <Plus size={17} /> Add filter
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!sheet.columns.length}
          >
            Apply filters
          </button>
          <small>
            {filters.length
              ? `${filters.length} applied · All conditions must match`
              : "Filters apply to charts, records, and Excel export."}
          </small>
        </div>
      </form>
    </section>
  );
}

function EmptyChart({ column, points, kind, failed }) {
  const text = failed
    ? "This chart is unavailable."
    : !column
      ? kind === "category"
        ? "No populated category column was detected."
        : "No chartable columns were detected."
      : points == null
        ? "Loading chart…"
        : "No records match the current selection.";
  return (
    <div className="chart-empty">
      <BarChart3 size={23} />
      <p>{text}</p>
    </div>
  );
}

const formatMonth = (label) => {
  const date = new Date(`${label}-01T00:00:00Z`);
  return Number.isFinite(+date)
    ? date.toLocaleDateString("en-IN", {
        month: "short",
        year: "2-digit",
        timeZone: "UTC",
      })
    : label;
};
const axisLabel = (label) =>
  label.length > 15 ? `${label.slice(0, 14)}…` : label;
const bucketLabel = (label) =>
  label
    .split(" – ")
    .map((value) => formatter.format(value))
    .join(" – ");
const tick = { fontSize: 13, fill: "#52617a" };
const tooltip = {
  contentStyle: { borderRadius: 8, borderColor: "#d8e0eb", fontSize: 14 },
  formatter: (count) => [number(count), "Records"],
};

export function WorksheetCharts({
  sheet,
  charts,
  chartFailed,
  focusColumn,
  onFocus,
  total,
}) {
  const { category } = worksheetColumns(sheet);
  const focus = charts[focusColumn];
  const categoryChart = charts[category?.key];
  const focusType = sheet.columns.find(
    (column) => column.key === focusColumn,
  )?.type;
  const isDate = focusType === "date";
  const kind = isDate
    ? "trend"
    : focusType === "number"
      ? "distribution"
      : "frequency";
  const formatLabel = kind === "distribution" ? bucketLabel : (label) => label;
  const points =
    isDate && focus?.data
      ? focus.data
          .filter((point) => /^\d{4}-\d{2}$/.test(point.label))
          .sort((a, b) => a.label.localeCompare(b.label))
      : focus?.data;
  const categories = categoryChart?.data;
  const breakdown = categories?.slice(0, 5) || [];
  const represented = breakdown.reduce((sum, point) => sum + point.count, 0);
  const remainder = total == null ? 0 : Math.max(0, total - represented);
  const distribution = remainder
    ? [...breakdown, { label: "Remaining records", count: remainder }]
    : breakdown;
  const quality = [
    [
      AlertTriangle,
      "amber",
      "Missing cells",
      sheet.missingCells,
      "Blank cells in the detected data range",
    ],
    [
      Copy,
      "violet",
      "Duplicate rows",
      sheet.duplicateRows,
      "Additional occurrences of identical rows",
    ],
    [
      AlertCircle,
      "blue",
      "Mixed-type columns",
      sheet.columns.filter((column) => column.type === "mixed").length,
      "Columns containing more than one data type",
    ],
  ];
  return (
    <>
      <div className="analytics-row">
        <section className="panel chart-panel">
          <div className="section-title chart-heading">
            <div>
              <h2>{chartHelp[kind]}</h2>
              <p>
                {isDate
                  ? "Up to 12 busiest months, shown in chronological order"
                  : "Counts for the selected column and current filters"}
              </p>
            </div>
            <select
              aria-label="Chart column"
              value={focusColumn}
              disabled={!sheet.columns.length}
              onChange={(e) => onFocus(e.target.value)}
            >
              {sheet.columns.map((column) => (
                <option key={column.key} value={column.key}>
                  {column.label}
                </option>
              ))}
            </select>
          </div>
          {points?.length ? (
            <ResponsiveContainer width="100%" height={210} minWidth={0}>
              {isDate ? (
                <LineChart
                  data={points}
                  margin={{ top: 10, right: 16, left: 0, bottom: 4 }}
                >
                  <CartesianGrid vertical={false} stroke="#e6ecf4" />
                  <XAxis
                    dataKey="label"
                    tickFormatter={formatMonth}
                    tick={tick}
                    tickMargin={9}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={tick}
                    tickFormatter={shortFormatter.format}
                    width={46}
                  />
                  <Tooltip {...tooltip} labelFormatter={formatMonth} />
                  <Line
                    type="linear"
                    dataKey="count"
                    stroke={palette[0]}
                    strokeWidth={3}
                    dot={{ r: 4, fill: palette[0] }}
                    isAnimationActive={false}
                  />
                </LineChart>
              ) : (
                <BarChart
                  data={points}
                  margin={{ top: 10, right: 16, left: 0, bottom: 4 }}
                >
                  <CartesianGrid vertical={false} stroke="#e6ecf4" />
                  <XAxis
                    dataKey="label"
                    tickFormatter={(label) => axisLabel(formatLabel(label))}
                    tick={tick}
                    tickMargin={9}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={tick}
                    tickFormatter={shortFormatter.format}
                    width={46}
                  />
                  <Tooltip {...tooltip} labelFormatter={formatLabel} />
                  <Bar
                    dataKey="count"
                    fill={palette[0]}
                    radius={[5, 5, 0, 0]}
                    maxBarSize={44}
                    isAnimationActive={false}
                  />
                </BarChart>
              )}
            </ResponsiveContainer>
          ) : (
            <EmptyChart
              column={focusColumn}
              points={points}
              failed={chartFailed}
            />
          )}
        </section>
        <section className="panel breakdown-panel">
          <div className="section-title">
            <div>
              <h2>Category breakdown</h2>
              <p>{category?.label || "Worksheet category counts"}</p>
            </div>
          </div>
          {breakdown.length ? (
            <div className="table-scroll">
              <table className="summary-table">
                <thead>
                  <tr>
                    <th scope="col">{category.label}</th>
                    <th scope="col">Records</th>
                    <th scope="col">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.map((point, i) => (
                    <tr key={i}>
                      <td title={point.label}>{point.label}</td>
                      <td>{number(point.count)}</td>
                      <td>
                        <div className="share">
                          <span className="share-track" aria-hidden="true">
                            <span
                              style={{
                                width: `${total ? Math.min(100, (point.count / total) * 100) : 0}%`,
                                background: palette[i],
                              }}
                            />
                          </span>
                          {total
                            ? `${number((point.count / total) * 100)}%`
                            : "—"}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyChart
              column={category}
              points={categories}
              kind="category"
              failed={chartFailed}
            />
          )}
        </section>
      </div>
      <div className="insights-row">
        <section className="panel donut-panel">
          <div className="section-title">
            <div>
              <h2>Record distribution</h2>
              <p>{category?.label || "Records by category"}</p>
            </div>
          </div>
          {breakdown.length ? (
            <div className="donut-body">
              <div className="donut-graphic">
                <ResponsiveContainer width="100%" height={160} minWidth={0}>
                  <PieChart>
                    <Pie
                      data={distribution}
                      dataKey="count"
                      nameKey="label"
                      innerRadius="61%"
                      outerRadius="94%"
                      paddingAngle={2}
                      isAnimationActive={false}
                    >
                      {distribution.map((_, i) => (
                        <Cell key={i} fill={palette[i]} />
                      ))}
                    </Pie>
                    <Tooltip {...tooltip} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="donut-total">
                  <strong title={total == null ? undefined : number(total)}>
                    {total == null ? "—" : shortFormatter.format(total)}
                  </strong>
                  <small>records</small>
                </div>
              </div>
              <ul className="chart-legend">
                {distribution.map((point, i) => (
                  <li key={i}>
                    <span
                      className="legend-dot"
                      style={{ background: palette[i] }}
                    />
                    <span title={point.label}>{point.label}</span>
                    <strong>{number(point.count)}</strong>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <EmptyChart
              column={category}
              points={categories}
              kind="category"
              failed={chartFailed}
            />
          )}
        </section>
        <section className="panel">
          <div className="section-title">
            <div>
              <h2>Top categories</h2>
              <p>Ranked by record count</p>
            </div>
          </div>
          {breakdown.length ? (
            <ul
              className="horizontal-bars"
              aria-label={`Top values for ${category.label}`}
            >
              {breakdown.map((point, i) => (
                <li key={i}>
                  <span className="bar-label" title={point.label}>
                    {point.label}
                  </span>
                  <span className="share-track" aria-hidden="true">
                    <span
                      style={{
                        width: `${(point.count / breakdown[0].count) * 100}%`,
                        background: palette[0],
                      }}
                    />
                  </span>
                  <strong>{number(point.count)}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyChart
              column={category}
              points={categories}
              kind="category"
              failed={chartFailed}
            />
          )}
        </section>
        <section className="panel quality-panel">
          <div className="section-title">
            <div>
              <h2>Data quality</h2>
              <p>Checks across the full worksheet</p>
            </div>
          </div>
          <ul className="quality-list">
            {quality.map(([Icon, tone, label, value, explanation]) => (
              <li key={label}>
                <span className={`metric-icon ${value ? tone : "green"}`}>
                  {value ? <Icon size={17} /> : <CheckCircle2 size={17} />}
                </span>
                <div>
                  <strong>{label}</strong>
                  <small>{explanation}</small>
                </div>
                <strong>{number(value)}</strong>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

export function DataExplorer({
  sheet,
  rows,
  loading,
  sort,
  direction,
  onSort,
  page,
  onPage,
  preview,
  onExplore,
  actions,
}) {
  const records = preview ? rows.rows.slice(0, 5) : rows.rows;
  return (
    <section className="panel data-panel" aria-busy={loading}>
      <div className="section-title">
        <div>
          <h2>{preview ? "Records preview" : "Worksheet records"}</h2>
          <p>
            {sheet.name} · {number(rows.total)} matching records ·{" "}
            {number(sheet.columnCount)} columns
          </p>
        </div>
        {!preview && actions}
      </div>
      <div
        className="table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable worksheet records"
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Excel row</th>
              {sheet.columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={
                    sort === column.key
                      ? direction === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                >
                  <button
                    onClick={() => onSort(column.key)}
                    title={`Sort by ${column.label}`}
                  >
                    {column.label}{" "}
                    {sort === column.key ? (
                      direction === "asc" ? (
                        "↑"
                      ) : (
                        "↓"
                      )
                    ) : (
                      <ChevronsUpDown size={15} />
                    )}
                  </button>
                  <small className="column-type">{column.type}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {records.map((row) => (
              <tr key={row.rowNumber}>
                <td className="row-number">{number(row.rowNumber)}</td>
                {sheet.columns.map((column) => {
                  const value = row.values[column.key];
                  return (
                    <td
                      key={column.key}
                      title={value == null ? "Missing" : String(value)}
                    >
                      {cellValue(value, column)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.rows.length && (
        <p className="table-empty" role="status">
          {loading
            ? "Loading worksheet records…"
            : "No records match your selection."}
        </p>
      )}
      {preview ? (
        <div className="preview-footer">
          <small>
            {number(records.length)} of {number(rows.total)} matching records
          </small>
          <button className="text-button" onClick={onExplore}>
            Explore records <ArrowRight size={17} />
          </button>
        </div>
      ) : (
        <div className="pagination">
          <span>25 records per page</span>
          <button
            aria-label="Previous page"
            disabled={page <= 1 || loading}
            onClick={() => onPage(page - 1)}
          >
            <ChevronLeft size={17} />
          </button>
          <span>
            {page} / {Math.max(1, Math.ceil(rows.total / 25))}
          </span>
          <button
            aria-label="Next page"
            disabled={page * 25 >= rows.total || loading}
            onClick={() => onPage(page + 1)}
          >
            <ChevronRight size={17} />
          </button>
        </div>
      )}
    </section>
  );
}

export function WorkbookStatus({ workbook, sheet }) {
  return (
    <aside className="panel status-panel">
      <div className="section-title">
        <h2>Workbook status</h2>
        <span className={`badge ${workbook.status}`}>{workbook.status}</span>
      </div>
      <div className="status-file">
        <span className="metric-icon blue">
          <FileSpreadsheet size={20} />
        </span>
        <strong>{workbook.name}</strong>
      </div>
      <dl>
        <div>
          <dt>Worksheet</dt>
          <dd>{sheet?.name || "—"}</dd>
        </div>
        <div>
          <dt>Uploaded</dt>
          <dd>{dateTime(workbook.createdAt)}</dd>
        </div>
        <div>
          <dt>File size</dt>
          <dd>{number(workbook.size / 1024)} KB</dd>
        </div>
        <div>
          <dt>Rows processed</dt>
          <dd>{number(workbook.processedRows || 0)}</dd>
        </div>
        <div>
          <dt>Workbook ID</dt>
          <dd className="workbook-id">{workbook._id}</dd>
        </div>
      </dl>
    </aside>
  );
}

export function WorksheetDetails({ workbook, sheet }) {
  return (
    <div className="details-stack">
      <details className="panel">
        <summary>Column profile &amp; data quality details</summary>
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Scrollable column profile"
        >
          <table>
            <thead>
              <tr>
                {[
                  "Column",
                  "Type",
                  "Missing",
                  "Distinct",
                  "Duplicate values",
                  "Minimum",
                  "Maximum",
                ].map((heading) => (
                  <th key={heading} scope="col">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.columns.map((column) => (
                <tr key={column.key}>
                  <td>{column.label}</td>
                  <td>{column.type}</td>
                  <td>{number(column.missing)}</td>
                  <td>{number(column.distinct)}</td>
                  <td>{number(column.duplicateValues)}</td>
                  <td>{cellValue(column.min ?? column.dateMin, column)}</td>
                  <td>{cellValue(column.max ?? column.dateMax, column)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <details className="panel">
        <summary>
          Potential worksheet relationships (
          {workbook.relationships?.length || 0})
        </summary>
        <p>
          Matched headers are candidates for review. Values and identifier
          uniqueness need verification.
        </p>
        {workbook.relationships?.length ? (
          workbook.relationships.map((relationship, i) => (
            <p key={i}>
              {
                workbook.sheets.find(
                  (item) => item.id === relationship.fromSheet,
                )?.name
              }{" "}
              ↔{" "}
              {
                workbook.sheets.find((item) => item.id === relationship.toSheet)
                  ?.name
              }{" "}
              · {relationship.label}
            </p>
          ))
        ) : (
          <p>No matching identifier-like headers detected.</p>
        )}
      </details>
    </div>
  );
}
