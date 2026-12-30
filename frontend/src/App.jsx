import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useSettings } from "./context/SettingsContext";

import {
  BarChart3,
  ChartNoAxesCombined,
  ClipboardPlus,
  FileText,
  Gauge,
  LayoutDashboard,
  LockKeyhole,
  Settings as SettingsIcon,
  Users,
} from "lucide-react";

import Dashboard from "./pages/ProductionDashboard";
import Department from "./pages/Department";
import WorkEntry from "./pages/WorkEntry";
import Production from "./pages/Production";
import Workers from "./pages/Workers";
import Attendance from "./pages/Attendance";
import Reports from "./pages/Reports";
import Settings from "./pages/Settings";
import Login from "./pages/Login";
import TechnovaHubPortal from "./pages/TechnovaHubPortal";
import { SettingsProvider } from "./context/SettingsContext";
import { API_URL } from "./config/api";
import { appPath, appRoot, pathWithinApp } from "./config/paths";

import "./App.css";

const CLIENT_ACCESS_MESSAGE = "Access to this module is restricted. Please contact TechnovaHub support.";
const WEBSITE_ACCESS_MESSAGE = "Access to this website is restricted. Please contact TechnovaHub support.";

function useClientAccess(token) {
  const [state, setState] = useState({ loading: true, websiteActive: false, modules: {}, error: false, retrying: false });
  useEffect(() => {
    if (!token) { setState({ loading: false, websiteActive: false, modules: {}, error: true, retrying: false }); return; }
    let alive = true;
    let timer;
    const load = async () => {
      try {
        const response = await fetch(`${API_URL}/api/client-access/status`, {
          headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) throw new Error("Access status unavailable");
        if (alive) setState({ loading: false, websiteActive: result.data.effectiveStatus === "active", modules: result.data.modules || {}, error: false, retrying: false });
      } catch {
        if (alive) setState(previous => ({ ...previous, loading: false, error: true, retrying: true }));
      } finally {
        if (alive) timer = window.setTimeout(load, 10_000);
      }
    };
    load();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [token]);
  return state;
}

const IntelligenceDashboard = lazy(() => import("./pages/Dashboard"));
const SmartDashboard = lazy(() => import("./features/smart-dashboard/SmartDashboard"));
const smartPath = "/smart-dashboard";
const isSmartPath = () => pathWithinApp() === smartPath;

function StarlitApp() {
  // =====================================================
  // LOGIN / AUTHENTICATION
  // =====================================================

  const [user, setUser] = useState(() => {
    const savedUser = localStorage.getItem("user");
    const token = localStorage.getItem("token");

    if (!savedUser || !token) {
      return null;
    }

    try {
      return JSON.parse(savedUser);
    } catch {
      localStorage.removeItem("user");
      localStorage.removeItem("token");
      return null;
    }
  });

  // =====================================================
  // SETTINGS
  // =====================================================

  const { settings, loading, error, refreshSettings } = useSettings();

  // =====================================================
  // PAGE STATE
  // =====================================================

  const [currentPage, setCurrentPage] = useState("overview");
  const [selectedDepartment, setSelectedDepartment] = useState(null);
  const [smartRoute, setSmartRoute] = useState(isSmartPath);
  const smartDashboardAllowed = user?.role === "superadmin";
  const visiblePage = smartRoute && smartDashboardAllowed ? "smart-dashboard" : currentPage;

  useEffect(() => {
    const syncPath = () => setSmartRoute(isSmartPath());
    window.addEventListener("popstate", syncPath);
    return () => window.removeEventListener("popstate", syncPath);
  }, []);

  useEffect(() => {
    if (user && !smartDashboardAllowed && smartRoute) {
      window.history.replaceState(null, "", appRoot());
      setSmartRoute(false);
    }
  }, [user, smartDashboardAllowed, smartRoute]);

  const denySmartDashboard = useCallback(() => {
    if (localStorage.getItem("token")?.startsWith("st3a_") || !isSmartPath()) return;
    window.history.replaceState(null, "", appRoot());
    setSmartRoute(false);
  }, []);

  const leaveSmartDashboard = () => {
    if (!isSmartPath()) return;
    window.history.pushState(null, "", appRoot());
    setSmartRoute(false);
  };

  const openSmartDashboard = () => {
    if (!smartDashboardAllowed || isSmartPath()) return;
    window.history.pushState(null, "", appPath(smartPath));
    setSmartRoute(true);
  };

  // =====================================================
  // LOGIN
  // =====================================================

  const handleLogin = (loggedInUser) => {
    setUser(loggedInUser);
    setSelectedDepartment(null);
    setCurrentPage("overview");
  };

  // =====================================================
  // LOGOUT
  // =====================================================

  const handleLogout = useCallback(() => {
    const token = localStorage.getItem("token");
    if (token?.startsWith("st3a_")) {
      void fetch(`${API_URL}/api/auth/logout`, {
        method: "POST", headers: { Authorization: "Bearer " + token }, keepalive: true,
      }).catch(() => {});
    }
    localStorage.removeItem("token");
    localStorage.removeItem("user");

    setUser(null);
    setSelectedDepartment(null);
    setCurrentPage("overview");
  }, []);

  const clientAccess = useClientAccess(localStorage.getItem("token"));
  const moduleByPage = { "smart-dashboard": "analytics", attendance: "attendance" };
  const pageModule = moduleByPage[visiblePage];
  const pageAllowed = !pageModule || clientAccess.modules[pageModule] === true;

  // =====================================================
  // DEPARTMENT
  // =====================================================

  const handleDepartmentClick = (department) => {
    setSelectedDepartment(department);
    setCurrentPage("department");
  };

  // =====================================================
  // OVERVIEW
  // =====================================================

  const goToOverview = () => {
    leaveSmartDashboard();
    setSelectedDepartment(null);
    setCurrentPage("overview");
  };

  // =====================================================
  // WORK ENTRY
  // =====================================================

  const openWorkEntry = () => {
    leaveSmartDashboard();
    setSelectedDepartment(null);
    setCurrentPage("workEntry");
  };

  // =====================================================
  // PAGE NAVIGATION
  // =====================================================

  const navigateTo = (page) => {
    leaveSmartDashboard();
    setSelectedDepartment(null);
    setCurrentPage(page);
  };

  // =====================================================
  // LOGIN SCREEN
  // =====================================================

  if (!user) {
    return <Login onLogin={handleLogin} />;
  }

  if (clientAccess.loading) return <main className="accessGate" role="status">Checking your Starlit access…</main>;
  if (!clientAccess.websiteActive && clientAccess.retrying) return <main className="accessGate" role="status"><LockKeyhole size={22} /> Checking your Starlit access. Retrying automatically… <button type="button" onClick={() => window.location.reload()}>Retry now</button></main>;
  if (!clientAccess.websiteActive) return <main className="accessRestricted"><div><LockKeyhole size={28} /><span>STARLIT ACCESS</span><h1>Website access restricted</h1><p>{WEBSITE_ACCESS_MESSAGE}</p><button type="button" onClick={() => window.location.reload()}>Retry</button><button type="button" className="accessLogout" onClick={handleLogout}>Log out</button></div></main>;

  // =====================================================
  // MAIN APPLICATION
  // =====================================================

  return (
    <div className="appShell">
      {/* =================================================
          SIDEBAR
          ================================================= */}

      <aside className="sidebar">
        {/* BRAND */}

        <div className="brand">
          <div className="brandMark">S</div>

          <div>
            <strong>ST★RLIT</strong>
            <span>STEEL SYSTEMS</span>
          </div>
        </div>

        {/* =================================================
            NAVIGATION
            ================================================= */}

        <nav>
          {/* OVERVIEW */}

          <button
            type="button"
            className={`navItem ${
              visiblePage === "overview" ||
              visiblePage === "department"
                ? "active"
                : ""
            }`}
            onClick={() => goToOverview()}
          >
            <LayoutDashboard size={18} />
            <span>Overview</span>
            {!<LockKeyhole size={14} className="navLock" />}
          </button>

          {/* DASHBOARD */}

          <button
            type="button"
            className={`navItem ${
              visiblePage === "dashboard" ? "active" : ""
            }`}
            onClick={() => navigateTo("dashboard")}
          >
            <Gauge size={18} />
            <span>Dashboard</span>
            {!<LockKeyhole size={14} className="navLock" />}
          </button>

          {smartDashboardAllowed && (
            <button type="button" className={`${visiblePage === "smart-dashboard" ? "navItem active" : "navItem"} ${!clientAccess.modules.analytics ? "navItemLocked" : ""}`}
              aria-current={visiblePage === "smart-dashboard" ? "page" : undefined} aria-disabled={!user.managedIdentity && !clientAccess.modules.analytics} onClick={() => (user.managedIdentity || clientAccess.modules.analytics) && openSmartDashboard()}>
              <ChartNoAxesCombined size={18} aria-hidden="true" />
              <span>Smart Dashboard</span>
              {!clientAccess.modules.analytics && <LockKeyhole size={14} className="navLock" />}
            </button>
          )}

          {/* WORK ENTRY */}

          <button
            type="button"
            className={`navItem ${
              visiblePage === "workEntry" ? "active" : ""
            }`}
            onClick={() => openWorkEntry()}
          >
            <ClipboardPlus size={18} />
            <span>Work Entry</span>
            {!<LockKeyhole size={14} className="navLock" />}
          </button>

          {/* PRODUCTION */}

          <button
            type="button"
            className={`navItem ${
              visiblePage === "production" ? "active" : ""
            }`}
            onClick={() => navigateTo("production")}
          >
            <BarChart3 size={18} />
            <span>Production</span>
            {!<LockKeyhole size={14} className="navLock" />}
          </button>

          <button type="button" className={`navItem ${!clientAccess.modules.attendance ? "navItemLocked" : ""} ${visiblePage === 'attendance' ? 'active' : ''}`} aria-disabled={!user.managedIdentity && !clientAccess.modules.attendance} onClick={() => (user.managedIdentity || clientAccess.modules.attendance) && navigateTo('attendance')}><Users size={18} /><span>Attendance</span>{!clientAccess.modules.attendance && <LockKeyhole size={14} className="navLock" />}</button>
          {/* WORKERS */}

          <button
            type="button"
            className={`navItem ${
              visiblePage === "workers" ? "active" : ""
            }`}
            onClick={() => navigateTo("workers")}
          >
            <Users size={18} />
            <span>Workers</span>
            {!<LockKeyhole size={14} className="navLock" />}
          </button>

          {/* REPORTS */}

          <button
            type="button"
            className={`navItem ${
              visiblePage === "reports" ? "active" : ""
            }`}
            onClick={() => navigateTo("reports")}
          >
            <FileText size={18} />
            <span>Reports</span>
            {!<LockKeyhole size={14} className="navLock" />}
          </button>
        </nav>

        {/* =================================================
            SIDEBAR BOTTOM
            ================================================= */}

        <div className="sidebarBottom">
          {/* SETTINGS */}

          {user.role === "superadmin" && (
  <button
    type="button"
    className={`navItem ${
      visiblePage === "settings" ? "active" : ""
    }`}
    onClick={() => navigateTo("settings")}
  >
    <SettingsIcon size={18} />
    <span>Settings</span>
  </button>
)}

          {/* LOGGED IN USER */}

          <div className="systemStatus">
            <span></span>

            <div>
              <strong>{user.name}</strong>
              <small>
                {user.role === "superadmin"
                  ? "Super Admin"
                  : "Admin"}
              </small>
            </div>
          </div>

          {/* LOGOUT */}

          <button
            type="button"
            className="navItem"
            onClick={handleLogout}
          >
            <span>Logout</span>
          </button>
        </div>
      </aside>

      {/* =================================================
          MAIN AREA
          ================================================= */}

      <div className="mainArea">
        {/* =================================================
            TOP BAR
            ================================================= */}

        <header className="topbar">
          <div>
            <span>
              {settings?.companyName?.toUpperCase() ||
                "PRODUCTION AUTOMATION"}
            </span>
          </div>

          <div className="topbarRight">
            <span>
              {new Date()
                .toLocaleDateString("en-GB", {
                  weekday: "short",
                  day: "2-digit",
                  month: "short",
                })
                .toUpperCase()}
            </span>

            <div className="topDivider"></div>

            <strong>
              {visiblePage === "dashboard"
                ? "DASHBOARD"
                : visiblePage === "smart-dashboard"
                ? "SMART DASHBOARD"
                : visiblePage === "workEntry"
                ? "WORK ENTRY"
                : visiblePage === "production"
                ? "PRODUCTION CONTROL"
                : visiblePage === "workers"
                ? "WORKFORCE"
                : visiblePage === "attendance"
                ? "ATTENDANCE"
                : visiblePage === "reports"
                ? "DAILY REPORT"
                : visiblePage === "settings"
                ? "SETTINGS"
                : selectedDepartment
                ? `${selectedDepartment} DEPARTMENT`
                : "PRODUCTION"}
            </strong>
          </div>
        </header>

        {/* =================================================
            SETTINGS STATUS
            ================================================= */}

        {error && (
          <div
            role="alert"
            className="settingsMessage settingsMessageError"
          >
            Settings unavailable.{" "}
            {settings
              ? "Showing last loaded configuration."
              : "Units and report preferences are unavailable."}

            <button type="button" onClick={refreshSettings}>
              Retry
            </button>
          </div>
        )}

        {loading && !settings && (
          <div role="status">Loading settings...</div>
        )}

        {/* =================================================
            OVERVIEW
            ================================================= */}

        {visiblePage === "overview" && (
          <Dashboard
            user={user}
            onDepartmentClick={handleDepartmentClick}
            onWorkEntryClick={openWorkEntry}
            onProductionClick={() => navigateTo("production")}
          />
        )}

        {/* =================================================
            DASHBOARD
            ================================================= */}

        {visiblePage === "dashboard" && (
          <Suspense
            fallback={
              <main className="dashboardPage">
                <div className="dashboardLoadingState">
                  Loading dashboard...
                </div>
              </main>
            }
          >
            <IntelligenceDashboard user={user} />
          </Suspense>
        )}

        {/* =================================================
            DEPARTMENT
            ================================================= */}

        {visiblePage === "smart-dashboard" && smartDashboardAllowed && clientAccess.modules.analytics && (
          <Suspense fallback={<main className="dashboardPage" role="status">Loading Smart Dashboard?</main>}>
            <SmartDashboard onSessionExpired={handleLogout} onAccessDenied={denySmartDashboard} />
          </Suspense>
        )}

        {visiblePage === "department" &&
          selectedDepartment && (
            <Department
              user={user}
              department={selectedDepartment}
              onBack={goToOverview}
            />
          )}

        {/* =================================================
            WORK ENTRY
            ================================================= */}

       {visiblePage === "workEntry" && (
  <WorkEntry user={user} />
)}

        {/* =================================================
            PRODUCTION
            ================================================= */}

        {visiblePage === "production" && <Production user={user} />}

        {/* =================================================
            WORKERS
            ================================================= */}

        {visiblePage === "workers" && <Workers user={user} />}
        {visiblePage === 'attendance' && clientAccess.modules.attendance && <Attendance user={user} onSignInAgain={handleLogout} />}

        {/* =================================================
            REPORTS
            ================================================= */}

        {visiblePage === "reports" && <Reports user={user} />}
        {pageModule && !pageAllowed && <section className="moduleRestricted" role="status"><LockKeyhole size={26} /><h2>{pageModule === "attendance" ? "Attendance access restricted" : pageModule === "analytics" ? "Production Analytics access restricted" : "Module access restricted"}</h2><p>{CLIENT_ACCESS_MESSAGE}</p></section>}

        {/* =================================================
            SETTINGS
            ================================================= */}

        {visiblePage === "settings" &&
  user.role === "superadmin" && <Settings user={user} />}
      </div>
    </div>
  );
}

function App() {
  const path = pathWithinApp();
  if (import.meta.env.VITE_STARLIT_PHASE3A !== "true" && (path === "/technovahub" || path.startsWith("/technovahub/"))) return <TechnovaHubPortal />;
  return <SettingsProvider><StarlitApp /></SettingsProvider>;
}

export default App;
