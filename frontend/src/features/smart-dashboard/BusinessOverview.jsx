import React from "react";
import {
  Activity, ArrowDownRight, ArrowUpRight, BarChart3, CalendarDays, CheckCircle2,
  CircleAlert, ClipboardList, Clock3, Layers3, Lightbulb, Users, Wallet,
} from "lucide-react";
import {
  CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { number } from "./Dashboard.jsx";

const metricIcons = {
  "Project records": ClipboardList,
  "Unique project codes": Layers3,
  "Completed records": CheckCircle2,
  "In-progress records": Clock3,
  "Completion rate": Activity,
  "Pending commitments": CalendarDays,
  "Active teams": Users,
  "Project managers": Users,
  Employees: Users,
  Orders: ClipboardList,
  Products: Layers3,
  "Average order value": Wallet,
  "Low-stock items": CircleAlert,
};
const statusColors = {
  Completed: "#168462", "In progress": "#d99416", Pending: "#b86c12",
  Blocked: "#c94045", Overdue: "#c94045", Delayed: "#a53137", Failed: "#a53137",
  Cancelled: "#7b8392", Unspecified: "#a8b3c3", "Other statuses": "#5b78b0",
};
const chartColor = (status) => statusColors[status] || statusColors["Other statuses"];
const shortNumber = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });
const formatValue = (value) => String(value).endsWith("%") ? value :
  Math.abs(Number(value)) >= 1e12 ? shortNumber.format(value) : number(value);

function BusinessKpis({ cards, onDrill }) {
  return (
    <section className="business-kpis" aria-label="Key performance indicators">
      {cards.map(({ label, value, tone, note, drill }) => {
        const Icon = metricIcons[label] || BarChart3;
        return (
          <button type="button" className={"kpi business-kpi " + tone} key={label}
            title={String(value)} onClick={() => onDrill(drill, label)}>
            <span className="kpi-top">
              <span className={"metric-icon " + tone}><Icon size={17} /></span>
              <span className="business-kpi-label">{label}</span>
              <ArrowUpRight className="kpi-link" size={15} aria-hidden="true" />
            </span>
            <strong>{formatValue(value)}</strong>
            {note && <small>{note}</small>}
          </button>
        );
      })}
    </section>
  );
}

function BusinessSummary({ summary, onDrill }) {
  const { statuses, rowCount, statusRemainder, completionRate, kind, cards, charts } = summary;
  const headlineMetric = cards.find((item) => item.label.startsWith("Total "));
  const trend = charts.find((chart) => chart.kind === "trend");
  return (
    <section className="panel business-summary">
      <div className="section-title">
        <h2>{statuses.length ? "Status overview" : kind === "General" ? "Worksheet overview" : kind + " overview"}</h2>
        <span className="overview-total">{number(rowCount)} {rowCount === 1 ? "record" : "records"}</span>
      </div>
      {statuses.length > 0 ? (
        <>
          <div className="status-headline">
            <strong>{completionRate === null ? statuses[0].label : number(completionRate) + "%"}</strong>
            <span>{completionRate === null ? "Most common status" : "Completion rate"}</span>
          </div>
          {(statuses.length > 1 || statusRemainder > 0) && (
            <div className="status-meter" aria-hidden="true">
              {statuses.map((item) => (
                <span key={item.label} style={{ flexGrow: item.count, background: chartColor(item.toneStatus) }} />
              ))}
              {statusRemainder > 0 && <span style={{ flexGrow: statusRemainder, background: "#abb7c7" }} />}
            </div>
          )}
          <div className="status-legend">
            {statuses.map((item) => (
              <button type="button" key={item.label} title={item.label + " · " + number(item.count) + " records"}
                onClick={() => onDrill(item.drill, item.label)}>
                <i style={{ background: chartColor(item.toneStatus) }} />
                <span>{item.label}</span><b>{number(item.count)}</b>
              </button>
            ))}
            {statusRemainder > 0 && <span><i style={{ background: "#abb7c7" }} /> Additional statuses <b>{number(statusRemainder)}</b></span>}
          </div>
        </>
      ) : (
        <>
          <div className="status-headline">
            <strong>{headlineMetric ? formatValue(headlineMetric.value) : number(rowCount)}</strong>
            <span>{headlineMetric?.label || "Records in this view"}</span>
          </div>
          <p>{trend ? "Activity recorded from " + trend.points[0].label + " through " + trend.points.at(-1).label + "." :
            rowCount ? "Browse the records below for individual entries." : "No records match this view."}</p>
        </>
      )}
    </section>
  );
}

function KeyInsights({ insights, onDrill }) {
  return (
    <section className="panel business-insights">
      <h2><Lightbulb size={20} /> Key insights</h2>
      {insights.length ? (
        <ul>
          {insights.map(({ text, drill }) => (
            <li key={text}>{drill ? (
              <button type="button" onClick={() => onDrill(drill, text)}>
                <span>{text}</span><ArrowDownRight size={14} aria-hidden="true" />
              </button>
            ) : <span>{text}</span>}</li>
          ))}
        </ul>
      ) : <p>The available records are summarized here and listed in the table below.</p>}
    </section>
  );
}

function WorkloadChart({ chart, onDrill }) {
  const max = chart.points[0].count;
  const segments = chart.stacked ? [...new Set(chart.points.flatMap((item) => Object.keys(item.statuses)))] : [];
  const singleColor = chart.tone === "violet" ? "#7555bb" : "#3972be";
  return (
    <section className="panel business-chart">
      <div className="section-title"><div><h2>{chart.title}</h2><p>Records {chart.more ? " · top " + chart.points.length + " shown" : ""}</p></div></div>
      <div className="workload-list">
        {chart.points.map((item) => (
          <button type="button" key={item.label}
            title={item.label + " · " + number(item.count) + " records" + segments.map((status) => " · " + status + " " + (item.statuses[status] || 0)).join("")}
            onClick={() => onDrill(item.drill, item.label)}>
            <span className="workload-label">{item.label}</span>
            <span className="workload-track" aria-hidden="true">
              {segments.length ? segments.filter((status) => item.statuses[status]).map((status) =>
                <i key={status} style={{ width: (100 * item.statuses[status] / max) + "%", background: chartColor(status) }} />
              ) : <i style={{ width: (100 * item.count / max) + "%", background: singleColor }} />}
            </span>
            <b>{number(item.count)}</b>
          </button>
        ))}
      </div>
      {segments.length > 0 && <div className="status-legend chart-legend">
        {segments.map((item) => <span key={item}><i style={{ background: chartColor(item) }} />{item}</span>)}
      </div>}
    </section>
  );
}

function TrendChart({ chart, onDrill }) {
  const periodLabel = (value) => value.length === 7 ? value : value.slice(5).split("-").reverse().join("/");
  const points = chart.points.map((point) => ({
    ...point,
    numeric: Number(point.value),
    timestamp: Date.parse(point.label),
  })).filter((point) => Number.isFinite(point.numeric));
  if (points.length < 2) return null;
  const dateLabel = (value) => Number.isFinite(value) ? new Date(value).toISOString().slice(0, points[0].label.length) : "";
  return (
    <section className="panel business-chart trend-chart">
      <div className="section-title">
        <div>
          <h2>{chart.title}</h2>
          <p>{chart.dateLabel}{chart.more > 0 && " · latest " + points.length + " periods"}</p>
        </div>
        <select aria-label={"View records for " + chart.title.toLowerCase()} value=""
          onChange={(event) => {
            const point = points.find((item) => item.label === event.target.value);
            if (point) onDrill(point.drill, point.label + " · " + chart.dateLabel);
          }}>
          <option value="">View period</option>
          {points.map((point) => <option key={point.label}>{point.label}</option>)}
        </select>
      </div>
      <ResponsiveContainer width="100%" height={205} minWidth={0}>
        <LineChart data={points} margin={{ top: 10, right: 16, left: 0, bottom: 4 }}>
          <CartesianGrid vertical={false} stroke="#e6edf4" />
          <XAxis dataKey="timestamp" type="number" domain={["dataMin", "dataMax"]} ticks={points.map((point) => point.timestamp)}
            tickFormatter={(value) => periodLabel(dateLabel(value))}
            minTickGap={24} tick={{ fontSize: 11 }} />
          <YAxis width={46} allowDecimals={chart.measure !== "Records"} tickFormatter={shortNumber.format} tick={{ fontSize: 11 }} />
          <Tooltip labelFormatter={dateLabel} formatter={(value) => [number(value), chart.measure]} />
          <Line dataKey="numeric" name={chart.measure} type="linear" stroke="#3972be" strokeWidth={2.5}
            activeDot={({ cx, cy, payload }) => (
              <circle cx={cx} cy={cy} r={6} fill="#3972be" stroke="#fff" strokeWidth={2} cursor="pointer"
                onClick={() => onDrill(payload.drill, payload.label + " · " + chart.dateLabel)} />
            )} dot={points.length <= 12} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </section>
  );
}

function Commitments({ summary, onDrill }) {
  if (!summary.deadlines.length) return null;
  return (
    <section className="panel business-chart commitment-chart">
      <div className="section-title"><div><h2>Commitment dates</h2><p>{summary.deadlineColumn} · earliest open or unclassified records</p></div></div>
      <div className="commitment-list">
        {summary.deadlines.map((item) => (
          <button type="button" key={item.rowNumber} onClick={() => onDrill({ kind: "row", value: item.rowNumber }, item.label)}>
            <CalendarDays size={16} aria-hidden="true" />
            <strong>{item.label}</strong>
            <span>{item.manager}</span>
            <time dateTime={item.date}>{new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(item.date))}</time>
            {item.overdue && <span className="business-status red">Overdue</span>}
            <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  );
}

export function BusinessOverview({ summary, onDrill }) {
  return (
    <>
      <BusinessKpis cards={summary.cards} onDrill={onDrill} />
      <div className="business-overview">
        <BusinessSummary summary={summary} onDrill={onDrill} />
        <KeyInsights insights={summary.insights} onDrill={onDrill} />
      </div>
      {(summary.charts.length > 0 || summary.deadlines.length > 0) && (
        <div className="business-charts">
          {summary.charts.map((chart) => chart.kind === "trend" ?
            <TrendChart key={chart.title} chart={chart} onDrill={onDrill} /> :
            <WorkloadChart key={chart.title} chart={chart} onDrill={onDrill} />)}
          <Commitments summary={summary} onDrill={onDrill} />
        </div>
      )}
    </>
  );
}

export function DataQuality({ summary, filtered }) {
  const { quality } = summary;
  const issues = quality.invalid + quality.sequences;
  return (
    <details className="panel business-quality">
      <summary>
        <span>Data quality</span>
        {issues > 0 && <span className="business-status red"><CircleAlert size={14} /> {number(issues)} date {issues === 1 ? "warning" : "warnings"}</span>}
      </summary>
      <p>Worksheet totals{filtered && " · date warnings reflect the current search and filters"}.</p>
      <dl>
        <div><dt>Meaningful columns</dt><dd>{number(quality.meaningful)}</dd></div>
        <div><dt>Empty trailing columns</dt><dd>{number(quality.excluded)}</dd></div>
        <div><dt>Data completeness</dt><dd>{quality.cells ? number(100 * (1 - quality.missing / quality.cells)) + "%" : "—"}</dd></div>
        <div><dt>Missing cells</dt><dd>{number(quality.missing)}</dd></div>
        <div><dt>Duplicate rows</dt><dd>{number(quality.duplicates)}</dd></div>
        <div><dt>Invalid dates</dt><dd>{number(quality.invalid)}</dd></div>
        <div><dt>Date sequence warnings</dt><dd>{number(quality.sequences)}</dd></div>
      </dl>
      {quality.invalid > 0 && <p>Invalid dates are excluded from deadline and trend calculations. The entered values remain in the records table.</p>}
      {quality.examples.length > 0 && (
        <ul className="quality-examples">
          {quality.examples.map((item, index) => (
            <li key={index}><b>Excel row {item.row} · {item.column}</b><span>{item.value}</span></li>
          ))}
        </ul>
      )}
    </details>
  );
}
