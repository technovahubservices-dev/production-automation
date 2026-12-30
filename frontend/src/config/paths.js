const configuredBasePath = import.meta.env.BASE_URL || import.meta.env.VITE_BASE_PATH || "/";

export const BASE_PATH = configuredBasePath === "/"
  ? "/"
  : `/${configuredBasePath.replace(/^\/+|\/+$/g, "")}/`;

export const appRoot = () => BASE_PATH;

export const appPath = (path = "") => {
  const suffix = String(path).replace(/^\/+/, "");
  return BASE_PATH === "/" ? `/${suffix}`.replace(/\/$/, "") || "/" : `${BASE_PATH}${suffix}`;
};

export const pathWithinApp = (pathname = window.location.pathname) => {
  if (BASE_PATH === "/") return pathname.replace(/\/$/, "") || "/";
  const base = BASE_PATH.replace(/\/$/, "");
  const relative = pathname === base ? "" : pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
  return relative.replace(/\/$/, "") || "/";
};
