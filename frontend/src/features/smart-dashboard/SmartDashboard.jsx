import React, { useCallback, useEffect, useRef, useState } from "react";
import {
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
import { DataExplorer, dateTime, number } from "./Dashboard.jsx";
import { BusinessOverview, DataQuality } from "./BusinessOverview.jsx";
import { API_URL } from "../../config/api";
import "./styles.css";

const navigation = [
  { id: "dashboard", label: "Overview", icon: LayoutDashboard },
  { id: "upload", label: "Upload Excel", icon: UploadCloud },
  { id: "history", label: "Uploaded Workbooks", icon: History },
  { id: "analytics", label: "Records", icon: BarChart3 },
  { id: "reports", label: "Reports", icon: FileText },
];
const descriptions = {
  dashboard: "",
  upload: "Upload an Excel workbook to analyze all of its worksheets.",
  history: "Find and reopen previously analyzed Excel workbooks.",
  analytics: "Search, sort, and filter the selected worksheet.",
  reports: "Export filtered worksheet records or a full-workbook summary.",
};

const apiUrl = (path) => API_URL + "/api/smart-dashboard" + path;
const sizeLabel = (bytes) => bytes < 1024 * 1024 ? number(bytes / 1024) + " KiB" : number(bytes / (1024 * 1024)) + " MiB";
const unavailableMessage = "Cannot reach Smart Dashboard. Try again shortly.";

const firstSheetId = (workbook) => workbook.sheets?.find((sheet) => sheet.rowCount > 0)?.id ?? workbook.sheets?.[0]?.id ?? 0;

function apiError(status, body, fallback) {
  if (status === 401) return "Your session expired. Sign in again to continue.";
  return body?.error || body?.message || fallback;
}

export default function SmartDashboard({ onSessionExpired, onAccessDenied }) {
  const [history, setHistory] = useState(null);
  const [recentWorkbooks, setRecentWorkbooks] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [workbook, setWorkbook] = useState(null);
  const [view, setView] = useState("dashboard");
  const [sheetId, setSheetId] = useState(0);
  const [rowResult, setRowResult] = useState(null);
  const [business, setBusiness] = useState(null);
  const [businessError, setBusinessError] = useState(null);
  const [summaryAttempt, setSummaryAttempt] = useState(0);
  const [drill, setDrill] = useState(null);
  const [search, setSearch] = useState("");
  const [querySearch, setQuerySearch] = useState("");
  const [filters, setFilters] = useState([]);
  const [sort, setSort] = useState("");
  const [direction, setDirection] = useState("asc");
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [uploadProgress, setUploadProgress] = useState(null);
  const [uploadLimits, setUploadLimits] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [exporting, setExporting] = useState(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef();
  const workbookSelection = useRef(0);
  const recordsHeading = useRef(null);
  const uploadRequest = useRef(null);
  useEffect(() => () => uploadRequest.current?.abort(), []);
  const sheet = workbook?.sheets?.find((s) => s.id === sheetId);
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
  const loadLimits = useCallback(async (signal) => {
    const response = await request("/limits", { signal });
    const limits = await response.json();
    if (!signal?.aborted) setUploadLimits(limits);
  }, [request]);
  const loadHistory = useCallback(
    async (p = 1) => {
      setHistoryLoading(true);
      try {
        const result = await (await request(`/workbooks?page=${p}`)).json();
        setHistory(result);
        if (p === 1) setRecentWorkbooks(result.items);
        return result; 
      } finally {
        setHistoryLoading(false);
      }
    },
    [request],
  );
  useEffect(() => {
    const controller = new AbortController();
    void loadLimits(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [loadLimits]);
  const selectWorksheet = useCallback((id) => {
    setSheetId(id);
    setSearch("");
    setQuerySearch("");
    setFilters([]);
    setSort("");
    setDirection("asc");
    setPage(1);
    setRowResult(null);
    setDrill(null);
    setBusiness(null);
    setBusinessError(null);
  }, []);
  const openWorkbook = async (id, destination = "dashboard") => {
    const selection = ++workbookSelection.current;
    setError("");
    try {
      const w = await (await request(`/workbooks/${id}`)).json();
      if (selection !== workbookSelection.current) return;
      setWorkbook(w);
      selectWorksheet(firstSheetId(w));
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
        const latest = library.items.find((item) => ["queued", "processing"].includes(item.status)) ||
          library.items.find((item) => item.status === "ready");
        if (!latest || !active || workbookSelection.current) return;
        const selected = await (
          await request(`/workbooks/${latest._id}`)
        ).json();
        if (!active || workbookSelection.current) return;
        setWorkbook(selected);
        selectWorksheet(firstSheetId(selected));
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
    const controller = new AbortController();
    let timer;
    const poll = async () => {
      try {
        const w = await (await request(`/workbooks/${workbook._id}`, { signal: controller.signal })).json();
        if (!controller.signal.aborted) {
          setWorkbook(w);
          if (w.status === "ready") selectWorksheet(firstSheetId(w));
          if (["ready", "failed"].includes(w.status))
            loadHistory().catch(() => {});
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 1800);
      }
    };
    timer = setTimeout(poll, 1000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [workbook?._id, workbook?.status, request, loadHistory, selectWorksheet]);
  useEffect(() => {
    const timer = setTimeout(() => { setQuerySearch(search); setPage(1); }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  const filterParams = useCallback(
    () =>
      new URLSearchParams({
        search: querySearch,
        ...(filters.length ? { filters: JSON.stringify(filters) } : {}),
      }),
    [querySearch, filters],
  );
  const params = useCallback(
    (column = sort, order = direction) => {
      const query = filterParams();
      if (drill?.selection) query.set("drill", JSON.stringify(drill.selection));
      if (column) {
        query.set("sort", column);
        query.set("direction", order);
      }
      return query;
    },
    [filterParams, drill, sort, direction],
  );
  const showWorksheet = view === "dashboard" || view === "analytics";
  const recordsPage = page;
  const sheetScope = `${workbook?._id}:${sheetId}`;
  const queryScope = `${sheetScope}:${filterParams()}`;
  const rowScope = `${queryScope}:${recordsPage}:${params()}`;
  const summary = business?.scope === queryScope ? business.data : null;
  const worksheetInfo = business?.sheetScope === sheetScope ? business.data : null;
  const hasCurrentRows = rowResult?.scope === rowScope;
  const rows = hasCurrentRows ? rowResult.rows : { rows: [], total: 0 };
  const pageError = error || (hasCurrentRows && rowResult.error);
  useEffect(() => {
    if (!showWorksheet || workbook?.status !== "ready" || !sheet) return;
    const abort = new AbortController();
    const p = params();
    p.set("page", recordsPage);
    p.set("pageSize", "25");
    request(`/workbooks/${workbook._id}/sheets/${sheetId}/rows?${p}`, {
      signal: abort.signal,
    })
      .then((r) => r.json())
      .then((result) => {
        if (!abort.signal.aborted)
          setRowResult({ scope: rowScope, rows: result });
      })
      .catch((e) => {
        if (!abort.signal.aborted) {
          setRowResult({ scope: rowScope, rows: { rows: [], total: 0 }, error: e.message });
        }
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
    sheet,
  ]);
  useEffect(() => {
    if (!showWorksheet || workbook?.status !== "ready" || !sheet) return;
    const abort = new AbortController();
    request(`/workbooks/${workbook._id}/sheets/${sheetId}/business?${filterParams()}`, { signal: abort.signal })
      .then((response) => response.json())
      .then((data) => {
        if (!abort.signal.aborted) {
          setBusiness({ scope: queryScope, sheetScope, data });
          setBusinessError(null);
        }
      })
      .catch((error) => {
        if (!abort.signal.aborted) setBusinessError({ scope: queryScope, message: error.message });
      });
    return () => abort.abort();
  }, [workbook?._id, workbook?.status, sheetId, sheet, filterParams, request, showWorksheet, queryScope, sheetScope, summaryAttempt]);
  const uploadKeys = useRef(new WeakMap());

  function upload(file) {
    if (!file || uploadRequest.current) return;
    setError("");
    setSelectedFile(file);
    if (!/\.xlsx$/i.test(file.name)) {
      setError(
        "Choose an .xlsx workbook. Convert legacy .xls files in Excel first.",
      );
      return;
    }
    if (!uploadLimits) {
      setError("Upload limits are unavailable. Reload them before uploading.");
      return;
    }
    if (file.size > uploadLimits.maxUploadBytes) {
      setError("Choose a workbook up to " + sizeLabel(uploadLimits.maxUploadBytes) + ".");
      return;
    }
    const token = localStorage.getItem("token");
    if (!token) { onSessionExpired(); return; }
    setUploadProgress(0);
    const data = new FormData();
    data.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiUrl("/workbooks"));
    xhr.responseType = "json";
    xhr.timeout = uploadLimits.uploadTimeoutMs + 5000;
    uploadRequest.current = xhr;
    xhr.onloadend = () => { uploadRequest.current = null; };
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    if (token.startsWith("st3a_")) {
      const key = uploadKeys.current.get(file) || crypto.randomUUID();
      uploadKeys.current.set(file, key);
      xhr.setRequestHeader("Idempotency-Key", key);
    }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable)
        setUploadProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status === 403) onAccessDenied();
      if (xhr.status === 401 && localStorage.getItem("token") === token) onSessionExpired();
      setUploadProgress(null);
      if (xhr.status !== 0 && xhr.status < 500 && xhr.status !== 429) uploadKeys.current.delete(file);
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
    xhr.onerror = () => {
      setUploadProgress(null);
      setError(unavailableMessage);
    };
    xhr.ontimeout = () => {
      setUploadProgress(null);
      setError("The upload took too long. Check your connection or try a smaller workbook.");
    };
    xhr.onabort = () => setUploadProgress(null);
    xhr.send(data);
  }
  async function cancelProcessing() {
    const id = workbook._id;
    setCancelling(true);
    try {
      const result = await (await request(`/workbooks/${id}/cancel`, { method: "POST" })).json();
      setWorkbook((current) => current?._id === id && current.status !== "ready" ? { ...current, ...result } : current);
      await loadHistory();
    } catch (error) {
      setError(error.message);
    } finally {
      setCancelling(false);
    }
  }
  async function download(type) {
    setExporting(type);
    try {
      setError("");
      const path =
        type === "pdf"
          ? `/workbooks/${workbook._id}/export.pdf`
          : `/workbooks/${workbook._id}/sheets/${sheetId}/export.xlsx?${params()}`;
      const largeExcel = type === "xlsx" && workbook.storedBytes > 32 * 1024 * 1024;
      if (largeExcel && typeof window.showSaveFilePicker === "function") {
        const handle = await window.showSaveFilePicker({ suggestedName: "worksheet-report.xlsx" });
        const response = await request(path);
        const file = await handle.createWritable();
        await response.body.pipeTo(file);
        return;
      }
      const blob = await (await request(path)).blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        type === "pdf" ? "workbook-summary.pdf" : "worksheet-report.xlsx";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (e.name !== "AbortError") setError(e.message);
    } finally {
      setExporting(null);
    }
  }
  const ready = workbook?.status === "ready";
  const title = view === "dashboard" ? "Smart Dashboard" : navigation.find((item) => item.id === view).label;
  const workbookOptions = workbook && !recentWorkbooks.some((item) => item._id === workbook._id)
    ? [workbook, ...recentWorkbooks] : recentWorkbooks;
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
  const drillToRecords = (selection, label) => {
    setDrill(selection ? { selection, label } : null);
    setPage(1);
    recordsHeading.current?.focus();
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
          {pageError && (
            <div className="error" role="alert">
              {pageError}
              <button aria-label="Dismiss error" onClick={() => {
                setError("");
                setRowResult((current) => current?.error ? { ...current, error: "" } : current);
              }}>
                <X size={16} />
              </button>
            </div>
          )}
          <div className="page-heading">
            <div>
              <h1>{title}</h1>
              {descriptions[view] && <p>{descriptions[view]}</p>}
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
                  disabled={uploadProgress !== null || !uploadLimits}
                  className="primary"
                  onClick={() => input.current.click()}
                >
                  <FileSpreadsheet size={17} />
                  {uploadProgress === null
                    ? "Choose Excel file"
                    : uploadProgress === 100 ? "Saving upload…" : `Uploading ${uploadProgress}%`}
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
                {uploadLimits ? <small>Up to {sizeLabel(uploadLimits.maxUploadBytes)} · .xlsx</small> :
                  <button type="button" className="text-button" onClick={() => loadLimits().catch((error) => setError(error.message))}>Load upload limits</button>}
                {selectedFile && <p className="upload-selected" title={selectedFile.name}><b>{selectedFile.name}</b> · {sizeLabel(selectedFile.size)}</p>}
                {selectedFile && pageError && uploadProgress === null && uploadLimits &&
                  selectedFile.size <= uploadLimits.maxUploadBytes && /\.xlsx$/i.test(selectedFile.name) && (
                  <button type="button" className="secondary" onClick={() => upload(selectedFile)}>Retry selected workbook</button>
                )}
                {uploadProgress !== null && (
                  <>
                    <progress aria-label="Upload progress" value={uploadProgress} max="100" />
                    <button type="button" className="secondary" onClick={() => uploadRequest.current?.abort()}>Cancel upload</button>
                  </>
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
                <div className="workbook-controls">
                  <div className="worksheet-picker workbook-picker">
                    <label htmlFor="workbook">Workbook</label>
                    <select id="workbook" title={workbook.name} value={workbook._id} onChange={(event) =>
                      event.target.value === "history" ? changeView("history") : openWorkbook(event.target.value, view)}>
                      {workbookOptions.map((item) => <option key={item._id} value={item._id}>{item.name}</option>)}
                      <option value="history">Browse workbook history…</option>
                    </select>
                  </div>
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
                  <span className={`badge ${workbook.status}`}>{workbook.status}</span>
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
                      <p role="status">
                        {workbook.status === "queued" ? "Waiting for the current workbook to finish." :
                          workbook.phase === "summarizing" ? "Building dashboard summaries" :
                          workbook.phase === "reading" ? "Reading Excel records" : "Validating the workbook"}
                        {workbook.activeWorksheet ? " · " + workbook.activeWorksheet : ""}
                      </p>
                      <p>{number(workbook.processedRows || 0)} records processed
                        {workbook.worksheetCount != null && " · " + number(workbook.worksheetsProcessed || 0) +
                          " of " + number(workbook.worksheetCount) + " worksheets read"}
                      </p>
                      <progress
                        aria-label="Processing progress"
                        max="100"
                        value={workbook.progress ?? 0}
                      />
                      <small>{workbook.status === "queued" ? "Queued" : (workbook.progress || 0) + "% through processing"}</small>
                      <button type="button" className="secondary" disabled={cancelling} onClick={cancelProcessing}>
                        {cancelling ? "Cancelling…" : "Cancel processing"}
                      </button>
                    </>
                  )}
                </section>
              )}
              {ready && (
                <>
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
                      {view === "dashboard" && (summary ? <BusinessOverview summary={summary} onDrill={drillToRecords} /> :
                        <section className="panel business-loading" role="status">
                          {businessError?.scope === queryScope ? <>
                            <p>{businessError.message}</p>
                            <button type="button" className="secondary" onClick={() => { setBusinessError(null); setSummaryAttempt((attempt) => attempt + 1); }}>Retry summary</button>
                          </> : <><LoaderCircle className="spin" size={18} /> Preparing worksheet overview…</>}
                        </section>)}
                      <DataExplorer
                        key={workbook._id + ":" + sheetId}
                        sheet={sheet}
                        summary={worksheetInfo}
                        rows={rows}
                        loading={!hasCurrentRows}
                        headingRef={recordsHeading}
                        search={search}
                        onSearch={setSearch}
                        filters={filters}
                        onApply={(value) => { setFilters(value); setPage(1); }}
                        drill={drill}
                        onClearDrill={() => { setDrill(null); setPage(1); }}
                        actions={
                          <div className="button-row">
                            <button type="button" className="secondary" disabled={excelDisabled} onClick={() => download("xlsx")}>
                              <Download size={16} /> {exporting === "xlsx" ? "Preparing Excel…" : "Excel data"}
                            </button>
                            <button type="button" className="secondary" disabled={!!exporting} onClick={() => download("pdf")}>
                              <Download size={16} /> {exporting === "pdf" ? "Preparing PDF…" : "PDF summary"}
                            </button>
                          </div>
                        }
                        sort={sort}
                        direction={direction}
                        page={page}
                        onPage={setPage}
                        onSort={(column) => {
                          setDirection(sort === column && direction === "asc" ? "desc" : "asc");
                          setSort(column);
                          setPage(1);
                        }}
                      />
                      {summary && <DataQuality summary={summary} filtered={Boolean(querySearch || filters.length)} />}
                    </>
                  )}
                  {showWorksheet && !sheet && <section className="panel">This workbook contains no worksheets.</section>}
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
