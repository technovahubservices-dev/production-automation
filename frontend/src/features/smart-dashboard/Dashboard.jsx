import React from "react";
import { ChevronLeft, ChevronRight, ChevronsUpDown, Columns3, ListFilter, Plus, Search, X } from "lucide-react";
import { dateRoles, parseBusinessDate, statusFor, statusTone } from "../../../../shared/smart-dashboard-semantics.mjs";

const formatter = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
export const number = (value) => formatter.format(value);
export const dateTime = (value) => new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const dateFormatter = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" });
const projectHeaders = {
  project: "Project name", projectCode: "Project code", manager: "Project manager",
  team: "Team", person: "Responsible person", status: "Current status",
  commitment: "Client commitment date", revision: "Revision count",
};
const blankFilter = { filterColumn: "", op: "eq", value: "" };

function recordValue(value, role, date1904, raw) {
  if (value == null || value === "") return "—";
  if (raw) return String(value);
  if (role === "status") {
    const status = statusFor(value);
    return <span className={"business-status " + statusTone(status)}>{status === "Other statuses" ? String(value) : status}</span>;
  }
  if (dateRoles.has(role)) {
    const date = parseBusinessDate(value, date1904);
    return date ? dateFormatter.format(new Date(date)) : <span className="invalid-date" title="Invalid date">{String(value)}</span>;
  }
  return String(value);
}

export function WorksheetFilters({
  sheet,
  summary,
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
    onApply([]);
  };
  return (
    <section className="panel filter-panel" aria-label="Worksheet filters">
      <div className="section-title">
        <h3>
          <ListFilter size={19} /> Filters
        </h3>
        <button className="text-button" onClick={clear}>
          Clear conditions
        </button>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onApply(draft.filter((filter) => filter.filterColumn));
        }}
      >
        {draft.map((filter, index) => {
          const column = sheet.columns.find((column) => column.key === filter.filterColumn);
          const type = dateRoles.has(summary?.columns[column?.key]) ? "date" : column?.type;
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

export function DataExplorer({
  sheet, summary, rows, loading, sort, direction, onSort, page, onPage,
  search, onSearch, filters, onApply, drill, onClearDrill, headingRef, actions,
}) {
  const [visible, setVisible] = React.useState(null);
  const [rawMode, setRawMode] = React.useState(false);
  const defaults = summary?.defaults || sheet.columns.slice(0, 7).map((c) => c.key);
  const keys = visible || defaults;
  const columns = rawMode ? sheet.columns : keys.map((key) => sheet.columns.find((c) => c.key === key)).filter(Boolean);
  const project = summary?.kind === "Projects";
  const header = (column) => project && !rawMode ? projectHeaders[summary.columns[column.key]] || column.label : column.label;
  const toggle = (key) => setVisible(keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key]);
  return (
    <section className="panel data-panel" aria-busy={loading}>
      <div className="section-title">
        <div>
          <h2 ref={headingRef} tabIndex={-1}>{project ? "Project tracker" : "Worksheet records"}</h2>
          <p>{sheet.name} · {loading ? "Loading records" : number(rows.total) + (rows.total === 1 ? " matching record" : " matching records")}</p>
        </div>
        {actions}
      </div>
      <div className="records-toolbar">
        <label className="search-field">
          <Search size={17} />
          <input aria-label="Search worksheet" placeholder={project ? "Search projects…" : "Search records…"}
            maxLength={160} value={search} onChange={(event) => onSearch(event.target.value)} />
        </label>
        <div className="records-controls">
          <details className="record-filter">
            <summary><ListFilter size={16} /> Filters {filters.length > 0 && "(" + filters.length + ")"}</summary>
            <WorksheetFilters sheet={sheet} summary={summary} filters={filters} onApply={onApply} />
          </details>
          <details className="record-columns">
            <summary><Columns3 size={16} /> Columns</summary>
            <div className="column-picker">
              <label><input type="checkbox" checked={rawMode} onChange={(event) => setRawMode(event.target.checked)} /> Show all parsed values</label>
              <button type="button" className="text-button" onClick={() => { setRawMode(false); setVisible(null); }}>Reset columns</button>
              <fieldset disabled={rawMode}>
                <legend>Visible columns</legend>
                {sheet.columns.map(({ key, label }) => (
                  <label key={key}><input type="checkbox" checked={keys.includes(key)}
                    disabled={keys.length === 1 && keys.includes(key)} onChange={() => toggle(key)} />{label}</label>
                ))}
              </fieldset>
            </div>
          </details>
        </div>
      </div>
      {drill && <div className="active-drill">
        Showing {drill.label}
        <button type="button" aria-label="Clear dashboard selection" onClick={onClearDrill}><X size={16} /></button>
      </div>}
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable worksheet records">
        <table className={project && !rawMode && columns.length <= 9 ? "project-records" : undefined}>
          <thead>
            <tr>
              <th scope="col" aria-label="Excel row">{project && !rawMode ? "Row" : "Excel row"}</th>
              {columns.map((column) => (
                <th key={column.key} scope="col"
                  aria-sort={sort === column.key ? direction === "asc" ? "ascending" : "descending" : undefined}>
                  <button type="button" onClick={() => onSort(column.key)} title={"Sort by " + header(column)}>
                    {header(column)} {sort === column.key ? direction === "asc" ? "↑" : "↓" : <ChevronsUpDown size={14} />}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.rows.map((row) => (
              <tr key={row.rowNumber}>
                <td className="row-number">{number(row.rowNumber)}</td>
                {columns.map((column) => {
                  const value = row.values[column.key];
                  return <td key={column.key} title={value == null ? undefined : String(value)}>
                    {recordValue(value, summary?.columns[column.key], sheet.date1904, rawMode)}
                  </td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.rows.length && <p className="table-empty" role="status">
        {loading ? "Loading worksheet records…" : "No records match your selection."}
      </p>}
      <div className="pagination">
        <span>25 records per page</span>
        <button type="button" aria-label="Previous page" disabled={page <= 1 || loading} onClick={() => onPage(page - 1)}>
          <ChevronLeft size={17} />
        </button>
        <span>{page} / {Math.max(1, Math.ceil(rows.total / 25))}</span>
        <button type="button" aria-label="Next page" disabled={page * 25 >= rows.total || loading} onClick={() => onPage(page + 1)}>
          <ChevronRight size={17} />
        </button>
      </div>
    </section>
  );
}
