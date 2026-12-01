import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Layers3,
  LoaderCircle,
  UploadCloud,
  X,
} from "lucide-react";
import {
  DataExplorer,
  WorkbookKpis,
  WorkbookStatus,
  WorksheetCharts,
  WorksheetDetails,
  WorksheetFilters,
  dateTime,
  number,
  worksheetColumns,
} from "./Dashboard.jsx";
import { API_URL } from "../../config/api";
import "./styles.css";

const navigation = [
  { id: "dashboard", label: "Dashboard Overview", icon: LayoutDashboard },
  { id: "upload", label: "Upload Excel", icon: UploadCloud },
  { id: "history", label: "Uploaded Workbooks", icon: History },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "reports", label: "Reports", icon: FileText },
];
const descriptions = {
  dashboard: "Workbook performance, record trends, and data quality.",
  upload: "Upload an Excel workbook to analyze all of its worksheets.",
  history: "Find and reopen previously analyzed Excel workbooks.",
  analytics: "Explore your worksheet with charts, search, and column filters.",
  reports: "Export filtered worksheet records or a full-workbook summary.",
};

const apiUrl = (path) => API_URL + "/api/smart-dashboard" + path;
const unavailableMessage = "Cannot reach Smart Dashboard. Try again shortly.";

function apiError(status, body, fallback) {
  if (status === 401) return "Your session expired. Sign in again to continue.";
  return body?.error || body?.message || fallback;
}

export default function SmartDashboard({ onSessionExpired, onAccessDenied }) {
  const [history, setHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [workbook, setWorkbook] = useState(null);
  const [view, setView] = useState("dashboard");
  const [sheetId, setSheetId] = useState(0);
  const [rowResult, setRowResult] = useState(null);
  const [charts, setCharts] = useState({});
  const [chartFailed, setChartFailed] = useState(false);
  const [chartColumn, setChartColumn] = useState("");
  const [search, setSearch] = useState("");
  const [querySearch, setQuerySearch] = useState("");
  const [filters, setFilters] = useState([]);
  const [sort, setSort] = useState("");
  const [direction, setDirection] = useState("asc");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [uploadProgress, setUploadProgress] = useState(null);
  const [exporting, setExporting] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const input = useRef();
  const workbookSelection = useRef(0);
  const filtersHeading = useRef(null);
  const uploadRequest = useRef(null);
  useEffect(() => () => uploadRequest.current?.abort(), []);
  const sheet = workbook?.sheets?.find((s) => s.id === sheetId);
  const { date, numeric, category } = worksheetColumns(sheet);
  const focusColumn = sheet?.columns.some(
    (column) => column.key === chartColumn,
  )
    ? chartColumn
    : date?.key ||
      numeric?.key ||
      category?.key ||
      sheet?.columns[0]?.key ||
      "";
  const request = useCallback(async (path, options = {}) => {
    const token = localStorage.getItem("token");
    if (!token) {
      onSessionExpired();
      throw Error(apiError(401));
    }
    let response;
    try {
      response = await fetch(apiUrl(path), {
        ...options,
        headers: { ...options.headers, Authorization: "Bearer " + token },
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw Error(unavailableMessage, { cause: error });
    }
    if (!response.ok) {
      if (response.status === 401 && localStorage.getItem("token") === token) onSessionExpired();
      if (response.status === 403) onAccessDenied();
      const body = await response.json().catch(() => ({}));
      throw Error(apiError(response.status, body, "Request failed."));
    }
    return response;
  }, [onSessionExpired, onAccessDenied]);
  const loadHistory = useCallback(
    async (p = 1) => {
      setHistoryLoading(true);
      try {
        const result = await (await request(`/workbooks?page=${p}`)).json();
        setHistory(result);
        return result; 
      } finally {
        setHistoryLoading(false);
      }
    },
    [request],
  );
  const selectWorksheet = useCallback((id) => {
    setSheetId(id);
    setSearch("");
    setQuerySearch("");
    setFilters([]);
    setSort("");
    setDirection("asc");
    setPage(1);
    setRowResult(null);
    setCharts({});
    setChartFailed(false);
    setChartColumn("");
  }, []);
  const openWorkbook = async (id, destination = "dashboard") => {
    const selection = ++workbookSelection.current;
    setError("");
    try {
      const w = await (await request(`/workbooks/${id}`)).json();
      if (selection !== workbookSelection.current) return;
      setWorkbook(w);
      selectWorksheet(w.sheets?.[0]?.id ?? 0);
      setView(destination);
      window.scrollTo(0, 0);
    } catch (e) {
      if (selection === workbookSelection.current) setError(e.message);
    }
  };
  useEffect(() => {
    let active = true;
    loadHistory()
      .then(async (library) => {
        const latest = library.items.find((item) => item.status === "ready");
        if (!latest || !active || workbookSelection.current) return;
        const selected = await (
          await request(`/workbooks/${latest._id}`)
        ).json();
        if (!active || workbookSelection.current) return;
        setWorkbook(selected);
        selectWorksheet(selected.sheets?.[0]?.id ?? 0);
      })
      .catch((error) => {
        if (active) setError(error.message);
      });
    return () => {
      active = false;
    };
  }, [loadHistory, request, selectWorksheet]);
  useEffect(() => {
    if (!workbook || !["queued", "processing"].includes(workbook.status))
      return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const w = await (await request(`/workbooks/${workbook._id}`)).json();
        if (!stopped) {
          setWorkbook(w);
          if (w.status === "ready") selectWorksheet(w.sheets?.[0]?.id ?? 0);
          if (["ready", "failed"].includes(w.status))
            loadHistory().catch(() => {});
        }
      } catch (e) {
        if (!stopped) setError(e.message);
      }
    }, 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [workbook?._id, workbook?.status, request, loadHistory, selectWorksheet]);
  useEffect(() => {
    const timer = setTimeout(() => setQuerySearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    setPage(1);
  }, [querySearch, filters, sort, direction]);
  const filterParams = useCallback(
    () =>
      new URLSearchParams({
        search: querySearch,
        ...(filters.length ? { filters: JSON.stringify(filters) } : {}),
      }),
    [querySearch, filters],
  );
  const activeSort = sort || (view === "dashboard" ? date?.key : "");
  const activeDirection = sort
    ? direction
    : view === "dashboard"
      ? "desc"
      : "asc";
  const params = useCallback(
    (column = sort, order = direction) => {
      const query = filterParams();
      if (column) {
        query.set("sort", column);
        query.set("direction", order);
      }
      return query;
    },
    [filterParams, sort, direction],
  );
  const showWorksheet = view === "dashboard" || view === "analytics";
  const recordsPage = view === "dashboard" ? 1 : page;
  const queryScope = `${workbook?._id}:${sheetId}:${filterParams()}`;
  const rowScope = `${queryScope}:${recordsPage}:${activeSort || ""}:${activeDirection}`;
  const hasCurrentRows = rowResult?.scope === rowScope;
  const rows = hasCurrentRows ? rowResult.rows : { rows: [], total: 0 };
  useEffect(() => {
    if (!showWorksheet || workbook?.status !== "ready" || !sheet) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    const p = params(activeSort, activeDirection);
    p.set("page", recordsPage);
    p.set("pageSize", "25");
    request(`/workbooks/${workbook._id}/sheets/${sheetId}/rows?${p}`, {
      signal: abort.signal,
    })
      .then((r) => r.json())
      .then((result) => {
        if (!abort.signal.aborted)
          setRowResult({ scope: rowScope, queryScope, rows: result });
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [
    workbook?._id,
    workbook?.status,
    sheetId,
    recordsPage,
    params,
    request,
    showWorksheet,
    rowScope,
    queryScope,
    activeSort,
    activeDirection,
  ]);
  useEffect(() => {
    if (
      !showWorksheet ||
      workbook?.status !== "ready" ||
      !sheet ||
      !focusColumn
    )
      return;
    const abort = new AbortController();
    const keys = [...new Set([focusColumn, category?.key].filter(Boolean))];
    setCharts({});
    setChartFailed(false);
    for (const key of keys) {
      const query = filterParams();
      query.set("column", key);
      request(`/workbooks/${workbook._id}/sheets/${sheetId}/chart?${query}`, {
        signal: abort.signal,
      })
        .then((response) => response.json())
        .then((result) => {
          if (!abort.signal.aborted)
            setCharts((current) => ({ ...current, [key]: result }));
        })
        .catch(() => {
          if (!abort.signal.aborted) setChartFailed(true);
        });
    }
    return () => abort.abort();
  }, [
    workbook?._id,
    workbook?.status,
    sheetId,
    focusColumn,
    category?.key,
    filterParams,
    request,
    showWorksheet,
  ]);
  function upload(file) {
    if (!file || uploadRequest.current) return;
    setError("");
    if (!/\.xlsx$/i.test(file.name)) {
      setError(
        "Choose an .xlsx workbook. Convert legacy .xls files in Excel first.",
      );
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setError("Choose a workbook up to 4 MiB.");
      return;
    }
    setUploadProgress(0);
    const token = localStorage.getItem("token");
    if (!token) { onSessionExpired(); return; }
    const data = new FormData();
    data.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiUrl("/workbooks"));
    xhr.responseType = "json";
    xhr.timeout = 65000;
    uploadRequest.current = xhr;
    xhr.onloadend = () => { uploadRequest.current = null; };
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable)
        setUploadProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status === 403) onAccessDenied();
      if (xhr.status === 401 && localStorage.getItem("token") === token) onSessionExpired();
      setUploadProgress(null);
      if (xhr.status !== 202 || !xhr.response?._id) {
        setError(apiError(xhr.status, xhr.response, "Upload failed."));
        return;
      }
      workbookSelection.current++;
      setWorkbook(xhr.response);
      selectWorksheet(0);
      setView("dashboard");
      loadHistory().catch(() => {});
    };
    xhr.onerror = xhr.ontimeout = () => {
      setUploadProgress(null);
      setError(unavailableMessage);
    };
    xhr.send(data);
  }
  async function download(type) {
    setExporting(type);
    try {
      setError("");
      const path =
        type === "pdf"
          ? `/workbooks/${workbook._id}/export.pdf`
          : `/workbooks/${workbook._id}/sheets/${sheetId}/export.xlsx?${params()}`;
      const blob = await (await request(path)).blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        type === "pdf" ? "workbook-summary.pdf" : "worksheet-report.xlsx";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e.message);
    } finally {
      setExporting(null);
    }
  }
  const ready = workbook?.status === "ready";
  const title = navigation.find((item) => item.id === view).label;
  const workbookView = ["dashboard", "analytics", "reports"].includes(view);
  const showLibrary = view === "history" || (workbookView && !workbook);
  const emptyLibrary = showLibrary && history?.total === 0;
  const excelDisabled = !sheet || !!exporting || search !== querySearch;
  const changeView = (destination) => {
    setView(destination);
    window.scrollTo(0, 0);
    if (destination === "history")
      loadHistory().catch((e) => setError(e.message));
  };
  const exploreRecords = () => {
    changeView("analytics");
    requestAnimationFrame(() => filtersHeading.current?.focus());
  };
  return (
    <main className="smartDashboard">
      <nav className="smartDashboardNav" aria-label="Smart Dashboard views">
        {navigation.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-current={view === id ? "page" : undefined}
            onClick={() => changeView(id)}>
            <Icon size={17} aria-hidden="true" /> {label}
          </button>
        ))}
      </nav>
      <div className="content">
          {error && (
            <div className="error" role="alert">
              {error}
              <button aria-label="Dismiss error" onClick={() => setError("")}>
                <X size={16} />
              </button>
            </div>
          )}
          <div className="page-heading">
            <div>
              <h1>{title}</h1>
              <p>{descriptions[view]}</p>
            </div>
            {view !== "upload" && !emptyLibrary && (
              <button className="primary" onClick={() => changeView("upload")}>
                <UploadCloud size={17} />
                Upload Excel
              </button>
            )}
          </div>
          {view === "upload" && (
            <div className="upload-layout">
              <section
                className={`upload-zone ${dragging ? "dragging" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  if (uploadProgress === null) upload(e.dataTransfer.files[0]);
                }}
              >
                <div className="upload-icon">
                  <UploadCloud size={34} />
                </div>
                <h2>Drop your workbook here</h2>
                <p>or browse your files to get started</p>
                <button
                  disabled={uploadProgress !== null}
                  className="primary"
                  onClick={() => input.current.click()}
                >
                  <FileSpreadsheet size={17} />
                  {uploadProgress === null
                    ? "Choose Excel file"
                    : `Uploading ${uploadProgress}%`}
                </button>
                <input
                  ref={input}
                  hidden
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => {
                    upload(e.target.files[0]);
                    e.target.value = "";
                  }}
                />
                <small>Up to 4 MiB ? .xlsx</small>
                {uploadProgress !== null && (
                  <progress
                    aria-label="Upload progress"
                    value={uploadProgress}
                    max="100"
                  />
                )}
              </section>
              <aside className="panel upload-guide">
                <h2>After you upload</h2>
                <ul>
                  <li>
                    <span className="metric-icon blue">
                      <Layers3 size={20} />
                    </span>
                    <div>
                      <strong>Detect worksheets</strong>
                      <p>Detect headers, records, and cell types.</p>
                    </div>
                  </li>
                  <li>
                    <span className="metric-icon green">
                      <BarChart3 size={20} />
                    </span>
                    <div>
                      <strong>Profile your data</strong>
                      <p>
                        See distributions, trends, missing cells, and
                        duplicates.
                      </p>
                    </div>
                  </li>
                  <li>
                    <span className="metric-icon violet">
                      <Download size={20} />
                    </span>
                    <div>
                      <strong>Export your findings</strong>
                      <p>
                        Download worksheet data in Excel or a workbook summary
                        in PDF.
                      </p>
                    </div>
                  </li>
                </ul>
              </aside>
            </div>
          )}
          {showLibrary &&
            !history &&
            (historyLoading ? (
              <p className="panel" role="status">
                Loading workbooks…
              </p>
            ) : (
              <section className="panel">
                <h2>Workbook library unavailable</h2>
                <button
                  className="text-button"
                  onClick={() => {
                    setError("");
                    loadHistory().catch((e) => setError(e.message));
                  }}
                >
                  Try again
                </button>
              </section>
            ))}
          {emptyLibrary && (
            <section className="panel empty-dashboard">
              <div className="upload-icon">
                <FileSpreadsheet size={30} />
              </div>
              <h2>No workbooks yet</h2>
              <p>
                Upload an Excel workbook to explore its KPIs, charts, and
                worksheets.
              </p>
              <button className="primary" onClick={() => setView("upload")}>
                <UploadCloud size={17} /> Upload Excel
              </button>
            </section>
          )}
          {showLibrary && history?.total > 0 && (
            <>
              {view !== "history" && (
                <div className="section-title">
                  <h2>Choose a workbook</h2>
                </div>
              )}
              <HistoryTable
                history={history}
                open={(id) =>
                  openWorkbook(id, view === "history" ? "dashboard" : view)
                }
              />
              <div className="pagination">
                <span>
                  {number(history.total)}{" "}
                  {history.total === 1 ? "workbook" : "workbooks"}
                </span>
                <button
                  aria-label="Previous workbook page"
                  disabled={history.page <= 1}
                  onClick={() =>
                    loadHistory(history.page - 1).catch((e) =>
                      setError(e.message),
                    )
                  }
                >
                  <ChevronLeft size={16} />
                </button>
                <span>Page {history.page}</span>
                <button
                  aria-label="Next workbook page"
                  disabled={history.page * 20 >= history.total}
                  onClick={() =>
                    loadHistory(history.page + 1).catch((e) =>
                      setError(e.message),
                    )
                  }
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </>
          )}
          {workbookView && workbook && (
            <>
              <section className="workbook-banner" aria-label="Active workbook">
                <div className="file-icon">
                  <FileSpreadsheet size={25} />
                </div>
                <div className="workbook-file">
                  <div className="workbook-name">
                    <h2 title={workbook.name}>{workbook.name}</h2>
                    <span className={`badge ${workbook.status}`}>
                      {workbook.status}
                    </span>
                  </div>
                  <p>
                    {number(workbook.size / 1024)} KB ·{" "}
                    {dateTime(workbook.createdAt)}
                  </p>
                </div>
                <div className="workbook-controls">
                  {ready && (
                    <div className="worksheet-picker">
                      <label htmlFor="sheet">Worksheet</label>
                      <select
                        id="sheet"
                        value={sheetId}
                        onChange={(e) =>
                          selectWorksheet(Number(e.target.value))
                        }
                        disabled={!workbook.sheets.length}
                      >
                        {!workbook.sheets.length && (
                          <option value={0}>No worksheets</option>
                        )}
                        {workbook.sheets.map((item) => (
                          <option value={item.id} key={item.id}>
                            {item.name} ({number(item.rowCount)}{" "}
                            {item.rowCount === 1 ? "record" : "records"})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <button
                    className="secondary"
                    onClick={() => changeView("history")}
                  >
                    Workbooks <ArrowRight size={16} />
                  </button>
                </div>
              </section>
              {!ready && (
                <section className="panel processing">
                  {workbook.status === "failed" ? (
                    <>
                      <h2>We couldn’t process this workbook</h2>
                      <p>{workbook.error}</p>
                      <button
                        className="primary"
                        onClick={() => setView("upload")}
                      >
                        Upload again
                      </button>
                    </>
                  ) : (
                    <>
                      <LoaderCircle className="spin" size={32} />
                      <h2>
                        {workbook.status === "queued"
                          ? "Your workbook is queued"
                          : "Analyzing your workbook"}
                      </h2>
                      <p>
                        {number(workbook.processedRows || 0)} records processed.
                        Analysis and quality checks can take a moment.
                      </p>
                      <progress
                        aria-label="Processing progress"
                        max="100"
                        value={workbook.progress || 2}
                      />
                      <small>
                        Processing progress is estimated; record counts are
                        exact.
                      </small>
                    </>
                  )}
                </section>
              )}
              {ready && (
                <>
                  {view === "dashboard" && (
                    <WorkbookKpis workbook={workbook} sheet={sheet} />
                  )}
                  {view === "analytics" && sheet && (
                    <WorkbookKpis
                      workbook={workbook}
                      sheet={sheet}
                      worksheetOnly
                    />
                  )}
                  {view === "reports" && (
                    <div className="reports-grid">
                      <ReportCard
                        icon={FileSpreadsheet}
                        tone="green"
                        title="Worksheet data"
                        description="Download the selected worksheet in Excel format. Applies the current search, filters, and sort order."
                        button={
                          exporting === "xlsx"
                            ? "Preparing Excel…"
                            : "Download Excel"
                        }
                        disabled={excelDisabled}
                        onDownload={() => download("xlsx")}
                      />
                      <ReportCard
                        icon={FileText}
                        tone="blue"
                        title="Workbook summary"
                        description="Download a PDF with the workbook's worksheet counts and data quality statistics."
                        button={
                          exporting === "pdf"
                            ? "Preparing PDF…"
                            : "Download PDF"
                        }
                        disabled={!!exporting}
                        onDownload={() => download("pdf")}
                      />
                    </div>
                  )}
                  {showWorksheet && sheet && (
                    <>
                      <WorksheetCharts
                        sheet={sheet}
                        charts={charts}
                        chartFailed={chartFailed}
                        focusColumn={focusColumn}
                        onFocus={setChartColumn}
                        total={
                          rowResult?.queryScope === queryScope
                            ? rowResult.rows.total
                            : null
                        }
                      />
                      <div className="records-row">
                        <div className="records-stack">
                          {view === "analytics" && (
                            <WorksheetFilters
                              key={`${workbook._id}:${sheetId}`}
                              headingRef={filtersHeading}
                              sheet={sheet}
                              search={search}
                              onSearch={setSearch}
                              filters={filters}
                              onApply={setFilters}
                            />
                          )}
                          <DataExplorer
                            sheet={sheet}
                            rows={rows}
                            loading={loading}
                            preview={view === "dashboard"}
                            onExplore={exploreRecords}
                            actions={
                              <div className="button-row">
                                <button
                                  className="secondary"
                                  disabled={excelDisabled}
                                  onClick={() => download("xlsx")}
                                >
                                  <Download size={17} />{" "}
                                  {exporting === "xlsx"
                                    ? "Preparing Excel…"
                                    : "Excel data"}
                                </button>
                                <button
                                  className="secondary"
                                  disabled={!!exporting}
                                  onClick={() => download("pdf")}
                                >
                                  <Download size={17} />{" "}
                                  {exporting === "pdf"
                                    ? "Preparing PDF…"
                                    : "PDF summary"}
                                </button>
                              </div>
                            }
                            sort={activeSort}
                            direction={activeDirection}
                            page={page}
                            onPage={setPage}
                            onSort={(column) => {
                              setDirection(
                                activeSort === column &&
                                  activeDirection === "asc"
                                  ? "desc"
                                  : "asc",
                              );
                              setSort(column);
                            }}
                          />
                        </div>
                        <WorkbookStatus workbook={workbook} sheet={sheet} />
                      </div>
                      {sheet.columns.some(
                        (column) => column.numericCount > 0,
                      ) && (
                        <details className="panel numeric-profile">
                          <summary>Worksheet numeric summaries</summary>
                          <div
                            className="table-scroll"
                            tabIndex={0}
                            role="region"
                            aria-label="Scrollable numeric summaries"
                          >
                            <table>
                              <thead>
                                <tr>
                                  <th scope="col">Column</th>
                                  <th scope="col">Sum</th>
                                  <th scope="col">Mean</th>
                                  <th scope="col">Numeric cells</th>
                                </tr>
                              </thead>
                              <tbody>
                                {sheet.columns
                                  .filter((column) => column.numericCount > 0)
                                  .map((column) => (
                                    <tr key={column.key}>
                                      <td>{column.label}</td>
                                      <td title={column.sum}>
                                        {number(column.sum)}
                                      </td>
                                      <td title={column.average}>
                                        {number(column.average)}
                                      </td>
                                      <td>{number(column.numericCount)}</td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                        </details>
                      )}
                      <WorksheetDetails workbook={workbook} sheet={sheet} />
                    </>
                  )}
                  {showWorksheet && !sheet && (
                    <WorkbookStatus workbook={workbook} />
                  )}
                </>
              )}
            </>
          )}
      </div>
    </main>
  );
}

function ReportCard({
  icon: Icon,
  tone,
  title,
  description,
  button,
  disabled,
  onDownload,
}) {
  return (
    <article className="panel report-card">
      <span className={`metric-icon ${tone}`}>
        <Icon size={23} />
      </span>
      <h2>{title}</h2>
      <p>{description}</p>
      <button className="primary" onClick={onDownload} disabled={disabled}>
        <Download size={18} /> {button}
      </button>
    </article>
  );
}
function HistoryTable({ history, open }) {
  return (
    <div className="panel history-panel">
      <div
        className="table-scroll"
        tabIndex={0}
        role="region"
        aria-label="Scrollable uploaded workbooks"
      >
        <table>
          <thead>
            <tr>
              <th>Workbook</th>
              <th className="history-detail">Uploaded</th>
              <th className="history-detail">Size</th>
              <th>Status</th>
              <th className="history-detail">Actions</th>
            </tr>
          </thead>
          <tbody>
            {history.items.map((w) => (
              <tr key={w._id}>
                <td>
                  <div className="filename">
                    <FileSpreadsheet size={19} />
                    <div>
                      <button
                        className="workbook-link"
                        onClick={() => open(w._id)}
                      >
                        {w.name}
                      </button>
                      <small>{w._id}</small>
                      <small className="history-mobile-meta">
                        {dateTime(w.createdAt)} · {number(w.size / 1024)} KB
                      </small>
                    </div>
                  </div>
                </td>
                <td className="history-detail">{dateTime(w.createdAt)}</td>
                <td className="history-detail">{number(w.size / 1024)} KB</td>
                <td>
                  <span className={`badge ${w.status}`}>{w.status}</span>
                </td>
                <td className="history-detail">
                  <button className="text-button" onClick={() => open(w._id)}>
                    Open <ArrowUpRight size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

