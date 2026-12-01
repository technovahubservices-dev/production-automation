import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useSettings } from "./context/SettingsContext";

import {
  BarChart3,
  ChartNoAxesCombined,
  ClipboardPlus,
  FileText,
  Gauge,
  LayoutDashboard,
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

import "./App.css";

const IntelligenceDashboard = lazy(() => import("./pages/Dashboard"));
const SmartDashboard = lazy(() => import("./features/smart-dashboard/SmartDashboard"));
const smartPath = "/smart-dashboard";
const isSmartPath = () => window.location.pathname.replace(/\/$/, "") === smartPath;

function App() {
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
      window.history.replaceState(null, "", "/");
      setSmartRoute(false);
    }
  }, [user, smartDashboardAllowed, smartRoute]);

  const denySmartDashboard = useCallback(() => {
    if (!isSmartPath()) return;
    window.history.replaceState(null, "", "/");
    setSmartRoute(false);
  }, []);

  const leaveSmartDashboard = () => {
    if (!isSmartPath()) return;
    window.history.pushState(null, "", "/");
    setSmartRoute(false);
  };

  const openSmartDashboard = () => {
    if (!smartDashboardAllowed || isSmartPath()) return;
    window.history.pushState(null, "", smartPath);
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
    localStorage.removeItem("token");
    localStorage.removeItem("user");

    setUser(null);
    setSelectedDepartment(null);
    setCurrentPage("overview");
  }, []);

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
            onClick={goToOverview}
          >
            <LayoutDashboard size={18} />
            <span>Overview</span>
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
          </button>

          {smartDashboardAllowed && (
            <button type="button" className={visiblePage === "smart-dashboard" ? "navItem active" : "navItem"}
              aria-current={visiblePage === "smart-dashboard" ? "page" : undefined} onClick={openSmartDashboard}>
              <ChartNoAxesCombined size={18} aria-hidden="true" />
              <span>Smart Dashboard</span>
            </button>
          )}

          {/* WORK ENTRY */}

          <button
            type="button"
            className={`navItem ${
              visiblePage === "workEntry" ? "active" : ""
            }`}
            onClick={openWorkEntry}
          >
            <ClipboardPlus size={18} />
            <span>Work Entry</span>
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
          </button>

          <button type="button" className={`navItem ${visiblePage === 'attendance' ? 'active' : ''}`} onClick={() => navigateTo('attendance')}><Users size={18} /><span>Attendance</span></button>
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

        {visiblePage === "smart-dashboard" && smartDashboardAllowed && (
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
        {visiblePage === 'attendance' && <Attendance user={user} onSignInAgain={handleLogout} />}

        {/* =================================================
            REPORTS
            ================================================= */}

        {visiblePage === "reports" && <Reports user={user} />}

        {/* =================================================
            SETTINGS
            ================================================= */}

        {visiblePage === "settings" &&
  user.role === "superadmin" && <Settings user={user} />}
      </div>
    </div>
  );
}

export default App;
