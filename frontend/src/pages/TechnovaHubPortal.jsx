import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity, ArrowRight, BookOpen, BriefcaseBusiness, Check, CircleHelp, Clock3, Code2,
  Eye, EyeOff, Fingerprint, Gauge, KeyRound, LayoutDashboard, LockKeyhole, LogOut, Menu,
  RefreshCw, ShieldCheck, User, X,
} from "lucide-react";
import { API_URL } from "../config/api";
import "./Login.css";
import "./TechnovaHubPortal.css";
import "./TechnovaHubAccess.css";

const LOGIN_PATH = "/technovahub/login";
const TOKEN_KEY = "technovahub_session";
const routeItems = [
  ["/technovahub/dashboard", "Overview", LayoutDashboard],
  ["/technovahub/client-access", "Client Access Management", ShieldCheck],
  ["/technovahub/api-management", "API Management", KeyRound],
  ["/technovahub/api-logs", "API Request Logs", Activity],
  ["/technovahub/api-documentation", "API Documentation", BookOpen],
  ["/technovahub/account-settings", "Account Settings", LockKeyhole],
];
const cleanPath = () => window.location.pathname.replace(/\/$/, "") || LOGIN_PATH;

async function authRequest(path, token, options = {}) {
  const response = await fetch(API_URL + "/api/technovahub/auth" + path, {
    ...options,
    headers: { ...(options.body && { "Content-Type": "application/json" }), ...(token && { Authorization: "Bearer " + token }), ...options.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.message || "TechnovaHub service is unavailable.");
  return data;
}

async function clientAccessRequest(path, token, options = {}) {
  const response = await fetch(API_URL + "/api/technovahub/client-access" + path, {
    method: options.method || "GET",
    headers: { ...(options.body && { "Content-Type": "application/json" }), Authorization: "Bearer " + token },
    ...(options.body && { body: JSON.stringify(options.body) }),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.message || "Client access data is unavailable.");
  return data;
}

function TechnovaHubPortal() {
  const [path, setPath] = useState(cleanPath);
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(sessionStorage.getItem(TOKEN_KEY)));
  const [mobileNav, setMobileNav] = useState(false);
  const menuButton = useRef(null);
  const closeButton = useRef(null);

  const closeNav = () => {
    setMobileNav(false);
    menuButton.current?.focus();
  };

  useEffect(() => {
    if (mobileNav) closeButton.current?.focus();
  }, [mobileNav]);

  const go = useCallback(next => {
    window.history.pushState({}, "", next);
    setPath(next);
    setMobileNav(false);
  }, []);

  const clearSession = useCallback(() => {
    sessionStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setUser(null);
    setChecking(false);
    if (cleanPath() !== LOGIN_PATH) window.history.replaceState({}, "", LOGIN_PATH);
    setPath(LOGIN_PATH);
  }, []);

  useEffect(() => {
    const onPop = () => { setPath(cleanPath()); setMobileNav(false); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (user && (path === LOGIN_PATH || path === "/technovahub")) {
      window.history.replaceState({}, "", "/technovahub/dashboard");
      setPath("/technovahub/dashboard");
    }
  }, [user, path]);

  useEffect(() => {
    if (!token) { setChecking(false); return; }
    let alive = true;
    setChecking(true);
    authRequest("/session", token).then(result => {
      if (alive) { setUser(result.user); setChecking(false); }
    }).catch(() => { if (alive) clearSession(); });
    return () => { alive = false; };
  }, [token, clearSession]);

  const login = async (username, password) => {
    const result = await authRequest("/login", null, { method: "POST", body: JSON.stringify({ username, password }) });
    if (result.user?.role !== "technovahub_admin") throw new Error("This account cannot access the TechnovaHub Control Panel.");
    sessionStorage.setItem(TOKEN_KEY, result.token);
    setToken(result.token);
    setUser(result.user);
    go("/technovahub/dashboard");
  };

  const logout = async () => {
    try { if (token) await authRequest("/logout", token, { method: "POST" }); }
    catch { /* Clear local access even if the service is offline. */ }
    clearSession();
  };

  if (checking) return <div className="th-portal th-loading" role="status">Verifying session…</div>;
  if (path === LOGIN_PATH || path === "/technovahub") {
    if (user) return <div className="th-portal th-loading" role="status">Opening control panel…</div>;
    return <TechnovaLogin onLogin={login} />;
  }
  if (!user) return <TechnovaLogin onLogin={login} />;
  const active = routeItems.find(([route]) => path === route)?.[1] || "Page not found";

  return <div className="th-portal th-shell">
    {mobileNav && <button type="button" className="th-scrim" aria-label="Close navigation" tabIndex={-1} onClick={closeNav} />}
    <aside id="th-sidebar" className={mobileNav ? "th-sidebar is-open" : "th-sidebar"} onKeyDown={event => {
      if (event.key === "Escape" && mobileNav) closeNav();
    }}>
      <div className="th-sidebar-brand">
        <PortalBrand />
        <button ref={closeButton} type="button" className="th-mobile-close th-icon-button" onClick={closeNav} aria-label="Close menu"><X size={20} /></button>
      </div>
      <nav className="th-nav" aria-label="TechnovaHub workspace">
        {routeItems.map(([route, label, Icon]) => (
          <a key={route} href={route} aria-current={path === route ? "page" : undefined} onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            go(route);
            if (mobileNav) menuButton.current?.focus();
          }}>
            <Icon size={20} aria-hidden="true" />
            <span>{label}</span>
          </a>
        ))}
      </nav>
      <div className="th-sidebar-bottom">
        <div className="th-profile">
          <div className="th-avatar" aria-hidden="true">{(user.name || "T").slice(0, 1).toUpperCase()}</div>
          <div><b>{user.name}</b><small>TechnovaHub Admin</small></div>
        </div>
        <button type="button" className="th-signout" onClick={logout}><LogOut size={19} /> Sign out</button>
      </div>
    </aside>
    <main className="th-main">
      <header className="th-topbar">
        <button ref={menuButton} type="button" className="th-menu-button th-icon-button" onClick={() => setMobileNav(true)} aria-label="Open menu" aria-expanded={mobileNav} aria-controls="th-sidebar"><Menu size={21} /></button>
        <h1>{active}</h1>
      </header>
      <div className="th-content">
        {path === "/technovahub/dashboard" && <Dashboard go={go} user={user} />}
        {path === "/technovahub/client-access" && <ClientAccessManagement token={token} />}
        {path === "/technovahub/api-management" && <ApiManagement />}
        {path === "/technovahub/api-logs" && <Unavailable title="Request logging is unavailable" icon={Activity} detail="Request logs will appear here once the external API is available." />}
        {path === "/technovahub/api-documentation" && <Documentation />}
        {path === "/technovahub/account-settings" && <AccountSettings user={user} />}
        {!routeItems.some(([route]) => route === path) && <Unavailable title="Page not found" icon={CircleHelp} detail="This Control Panel route is not available." />}
      </div>
    </main>
  </div>;
}

function PortalBrand() {
  return <div className="th-brand">
    <span className="th-brand-icon"><Activity size={24} aria-hidden="true" /></span>
    <div><strong>TechnovaHub</strong><small>Admin portal</small></div>
  </div>;
}

function TechnovaLogin({ onLogin }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async event => {
    event.preventDefault();
    setError("");
    if ([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(password)].length < 6) {
      setError("Password must contain at least 6 characters.");
      return;
    }
    if (new TextEncoder().encode(password).length > 72) {
      setError("Password must not exceed 72 UTF-8 bytes.");
      return;
    }
    setBusy(true);
    try { await onLogin(username.trim(), password); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  return <main className="th-portal th-login loginPage">
    <section className="th-login-card loginPanel" aria-labelledby="th-login-heading">
      <div className="th-login-brand"><PortalBrand /></div>
      <div className="th-login-heading">
        <h1 id="th-login-heading">Welcome back</h1>
        <p>Sign in with your TechnovaHub administrator account.</p>
      </div>
      <form className="th-login-form" onSubmit={submit}>
        <div className="th-login-field">
          <label htmlFor="th-username">Username</label>
          <div className="loginInput">
            <User size={19} aria-hidden="true" />
            <input id="th-username" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} required />
          </div>
        </div>
        <div className="th-login-field">
          <label htmlFor="th-password">Password</label>
          <div className="loginInput loginPasswordInput">
            <LockKeyhole size={19} aria-hidden="true" />
            <input id="th-password" type={showPassword ? "text" : "password"} autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required />
            <button type="button" className="th-password-toggle loginPasswordToggle" onClick={() => setShowPassword(visible => !visible)} aria-label={showPassword ? "Hide password" : "Show password"} aria-controls="th-password">
              {showPassword ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
            </button>
          </div>
        </div>
        {error && <div className="th-alert" role="alert">{error}</div>}
        <button type="submit" className="th-primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}<ArrowRight size={18} aria-hidden="true" /></button>
      </form>
    </section>
  </main>;
}

function Dashboard({ go, user }) {
  const cards = [
    ["Biometric Attendance", Fingerprint, "Face verification and attendance reporting."],
    ["Production Analytics", BriefcaseBusiness, "Workbook analytics, records, and reports."],
    ["Active API Tokens", KeyRound, "Token issuance is unavailable."],
    ["Total API Requests", Activity, "Requests are not being tracked."],
    ["API Service Status", Gauge, "The external API is not configured."],
  ];
  return <>
    <section className="th-welcome th-panel">
      <div>
        <h2>Welcome, {user.name?.trim().split(/\s+/)[0] || user.username}</h2>
        <p>Manage Starlit website access, module permissions, and access history.</p>
      </div>
      <button type="button" className="th-primary" onClick={() => go("/technovahub/client-access")}>Manage client access <ArrowRight size={18} /></button>
    </section>
    <section className="th-overview" aria-labelledby="th-service-overview">
      <h2 id="th-service-overview">Service overview</h2>
      <div className="th-card-grid">
        {cards.map(([title, Icon, description], index) => {
          const starlitModule = index < 3;
          return <article className="th-stat-card th-panel" key={title}>
            <div className="th-card-top">
              <span className={starlitModule ? "th-card-icon" : "th-card-icon is-muted"}><Icon size={21} aria-hidden="true" /></span>
              <span className={starlitModule ? "th-status-badge th-module-badge" : "th-status-badge"}>{starlitModule ? "Starlit module" : "Unavailable"}</span>
            </div>
            <h3>{title}</h3>
            <p>{description}</p>
          </article>;
        })}
      </div>
    </section>
    <section className="th-next-panel th-panel">
      <span className="th-card-icon is-muted"><Code2 size={21} aria-hidden="true" /></span>
      <div><h3>External API access</h3><p>Service configuration and token management are unavailable.</p></div>
      <button type="button" className="th-secondary" onClick={() => go("/technovahub/api-management")}>View API management <ArrowRight size={17} /></button>
    </section>
  </>;
}

const scopes = ["attendance:read", "analytics:read"];

function ApiManagement() {
  return <div className="th-page-stack">
    <Unavailable title="API service is not configured" icon={Code2} detail="Service connection details and credentials will be available when the external API is configured." />
    <section className="th-panel">
      <div className="th-panel-head"><h2>Service connection</h2></div>
      <dl className="th-data-list"><div><dt>Base URI</dt><dd>Not configured</dd></div></dl>
    </section>
    <section className="th-panel">
      <div className="th-panel-head"><div><h2>Generate a token</h2><p>Token creation requires an external API connection.</p></div></div>
      <div className="th-form-grid">
        <label>Client or application name<input disabled /></label>
        <label>Token expiry<select disabled defaultValue=""><option value="">Unavailable</option></select></label>
      </div>
      <fieldset className="th-scope-group">
        <legend>Module access permissions</legend>
        <div className="th-scope-list">{scopes.map(scope => <label key={scope}><input type="checkbox" disabled /> <code>{scope}</code></label>)}</div>
      </fieldset>
      <button type="button" disabled className="th-primary"><KeyRound size={18} /> Generate token</button>
    </section>
    <section className="th-panel">
      <div className="th-panel-head"><h2>Active tokens</h2></div>
      <div className="th-empty"><KeyRound size={20} aria-hidden="true" /><p>Token inventory is unavailable.</p></div>
    </section>
  </div>;
}

const moduleDefinitions = [
  ["attendance", "Biometric Attendance", "Face verification, passkey check-in and check-out, and attendance reporting.", Fingerprint],
  ["analytics", "Production Analytics Dashboard", "Workbook upload, analytics, records and reports.", Gauge],
];
const indiaToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const emptyClientAccess = () => ({ status: "suspended", startsAt: indiaToday(), expiresAt: "", modules: { attendance: false, analytics: false } });
const showDate = value => value ? new Date(value + "T00:00:00+05:30").toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "Not configured";
const dateTime = value => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

function ClientAccessManagement({ token }) {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(emptyClientAccess);
  const [audit, setAudit] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const [accessResult, auditResult] = await Promise.all([
        clientAccessRequest("/", token), clientAccessRequest("/audit?limit=10", token),
      ]);
      const access = accessResult.data;
      setSaved(access);
      setDraft(access.configured ? { status: access.websiteStatus, startsAt: access.startsAt, expiresAt: access.expiresAt, modules: { ...access.modules } } : emptyClientAccess());
      setAudit(auditResult.data || []);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { refresh(); }, [token]);

  const setField = (key, value) => setDraft(previous => ({ ...previous, [key]: value }));
  const setModule = (key, value) => setDraft(previous => ({ ...previous, modules: { ...previous.modules, [key]: value } }));
  const save = async event => {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await clientAccessRequest("/", token, { method: "PUT", body: draft });
      setSaved(result.data);
      setDraft({ status: result.data.websiteStatus, startsAt: result.data.startsAt, expiresAt: result.data.expiresAt, modules: { ...result.data.modules } });
      setNotice(result.unchanged ? "No changes to save." : "Client access settings saved. Changes apply to existing Starlit sessions immediately.");
      const logResult = await clientAccessRequest("/audit?limit=10", token);
      setAudit(logResult.data || []);
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  };

  const statusLabel = { active: "Active", expired: "Expired", scheduled: "Scheduled", unconfigured: "Not configured" }[saved?.effectiveStatus] || "Suspended";
  const updated = saved?.updatedAt ? dateTime(saved.updatedAt) : "Not saved";

  return <div className="th-page-stack">
    {error && <div className="th-alert" role="alert">{error}</div>}
    {notice && <div className="th-success" role="status"><Check size={16} />{notice}</div>}
    <section className="th-panel th-client-summary">
      <div className="th-client-logo" aria-hidden="true">S</div>
      <div><h2>Starlit</h2><p>Website and module access</p></div>
      <span className={"th-client-status th-status-" + (saved?.effectiveStatus || "loading")}>{loading ? "Checking status…" : statusLabel}</span>
    </section>
    <form onSubmit={save} className="th-panel th-access-form">
      <div className="th-panel-head"><h2>Website access</h2></div>
      <div className="th-access-control-row">
        <div><h3>Access status</h3><p>Suspending access blocks Starlit operational APIs.</p></div>
        <div className="th-status-actions" role="group" aria-label="Website access status">
          <button type="button" className="th-secondary" aria-pressed={draft.status === "active"} onClick={() => setField("status", "active")} disabled={loading || saving}><Check size={17} /> Activate</button>
          <button type="button" className="th-secondary th-suspend" aria-pressed={draft.status === "suspended"} onClick={() => setField("status", "suspended")} disabled={loading || saving}><LockKeyhole size={17} /> Suspend</button>
        </div>
      </div>
      <div className="th-form-grid">
        <label>Access start date<input type="date" value={draft.startsAt} onChange={e => setField("startsAt", e.target.value)} required disabled={loading || saving} /></label>
        <label>Access expiry date<input type="date" value={draft.expiresAt} onChange={e => setField("expiresAt", e.target.value)} required min={draft.startsAt} disabled={loading || saving} /></label>
      </div>
      <dl className="th-data-list th-access-summary-line">
        <div><dt>Current access start</dt><dd>{showDate(saved?.startsAt)}</dd></div>
        <div><dt>Current access expiry</dt><dd>{showDate(saved?.expiresAt)}</dd></div>
        <div><dt>Last updated</dt><dd>{updated}</dd></div>
      </dl>
      <section className="th-permissions" aria-labelledby="th-permissions-heading">
        <h2 id="th-permissions-heading">Module access permissions</h2>
        <div className="th-module-switches">
          {moduleDefinitions.map(([key, title, description, Icon]) => <div className="th-module-switch" key={key}>
            <span className="th-card-icon" aria-hidden="true"><Icon size={20} /></span>
            <div className="th-module-copy"><h3>{title}</h3><p>{description}</p></div>
            <label className="th-switch">
              <input type="checkbox" role="switch" aria-label={title + " access"} checked={draft.modules[key]} onChange={e => setModule(key, e.target.checked)} disabled={loading || saving} />
              <span className="th-switch-track" aria-hidden="true" />
              <span className="th-switch-state" aria-hidden="true">{draft.modules[key] ? "On" : "Off"}</span>
            </label>
          </div>)}
        </div>
      </section>
      <div className="th-access-form-footer">
        <p>Saving applies these settings to existing Starlit sessions.</p>
        <button type="submit" className="th-primary" disabled={loading || saving}>{saving ? "Saving…" : "Save changes"}</button>
      </div>
    </form>
    <section className="th-panel">
      <div className="th-panel-head">
        <h2>Recent access changes</h2>
        <button className="th-icon-button" type="button" onClick={refresh} disabled={loading} aria-label="Refresh access history"><RefreshCw size={18} /></button>
      </div>
      {audit.length ? <div className="th-audit-list">
        {audit.map(item => <article key={item._id}>
          <span className="th-card-icon is-muted"><Activity size={19} aria-hidden="true" /></span>
          <div className="th-audit-main">
            <h3>{item.actions.map(action => {
              const words = action.toLowerCase().replaceAll("_", " ");
              return words.charAt(0).toUpperCase() + words.slice(1);
            }).join(" · ")}</h3>
            <p>{item.changedByName} · {item.changedByUsername}</p>
            <time dateTime={item.createdAt}>{dateTime(item.createdAt)}</time>
          </div>
          <div className="th-audit-modules">{moduleDefinitions.map(([key, label]) => <span className="th-status-badge" key={key}>{label.split(" ")[0]} {item.updated.modules[key] ? "on" : "off"}</span>)}</div>
        </article>)}
      </div> : <div className="th-empty"><Clock3 size={20} aria-hidden="true" /><p>{loading ? "Loading access history…" : "No access changes recorded."}</p></div>}
    </section>
  </div>;
}

function Documentation() {
  return <div className="th-page-stack">
    <Unavailable title="Documentation is unavailable" icon={BookOpen} detail="The API contract will be published once the external REST API is available." />
    <section className="th-panel">
      <div className="th-panel-head"><div><h2>Planned read-only scopes</h2><p>These scopes are reserved for future API access.</p></div></div>
      <ul className="th-scope-list">{scopes.map(scope => <li key={scope}><Code2 size={18} aria-hidden="true" /><code>{scope}</code></li>)}</ul>
    </section>
  </div>;
}

function AccountSettings({ user }) {
  return <div className="th-page-stack">
    <section className="th-panel">
      <div className="th-panel-head"><h2>Your account</h2></div>
      <div className="th-account-panel">
        <div className="th-avatar" aria-hidden="true">{(user.name || "T").slice(0, 1).toUpperCase()}</div>
        <div><h3>{user.name}</h3><p>{user.username}</p></div>
        <span className="th-status-badge th-module-badge">TechnovaHub Admin</span>
      </div>
    </section>
    <section className="th-panel th-unavailable">
      <span className="th-card-icon"><ShieldCheck size={22} aria-hidden="true" /></span>
      <div><h2>Password management</h2><p>Contact your TechnovaHub system administrator to update your password.</p></div>
    </section>
  </div>;
}

function Unavailable({ title, detail, icon: Icon = CircleHelp }) {
  return <section className="th-panel th-unavailable">
    <span className="th-card-icon is-muted"><Icon size={22} aria-hidden="true" /></span>
    <div><h2>{title}</h2><p>{detail}</p></div>
  </section>;
}

export default TechnovaHubPortal;
