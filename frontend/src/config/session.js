// Several Starlit pages call fetch directly. Only observe requests carrying
// the current Starlit bearer to our own API, never portal or third-party calls.
function watchSession(browser, api, token, onExpired) {
  const original = browser.fetch;
  const base = new URL(api + "/api/", browser.location.href).href;
  let active = true;
  const observed = async (input, options) => {
    const response = await original.call(browser, input, options);
    if (active && response.status === 401 && browser.localStorage.getItem("token") === token) {
      const url = new URL(input.url ?? input, browser.location.href);
      const headers = new Headers(options?.headers ?? input.headers);
      if (url.href.startsWith(base) && headers.get("Authorization") === "Bearer " + token) {
        active = false;
        browser.localStorage.removeItem("token");
        browser.localStorage.removeItem("user");
        onExpired();
      }
    }
    return response;
  };
  browser.fetch = observed;
  return () => {
    active = false;
    if (browser.fetch === observed) browser.fetch = original;
  };
}

export function monitorAccess(browser, api, token, update, onExpired) {
  let stopped = false;
  let timer;
  let failures = 0;
  const unsubscribe = watchSession(browser, api, token, () => {
    stop();
    onExpired();
  });
  function stop() {
    stopped = true;
    browser.clearTimeout(timer);
    unsubscribe();
  }
  async function load() {
    try {
      const response = await browser.fetch(api + "/api/client-access/status", {
        headers: { Authorization: "Bearer " + token }, cache: "no-store",
      });
      if (stopped || response.status === 401) return;
      if (response.status === 403) {
        update({ websiteActive: false, modules: {} });
        return;
      }
      const result = await response.json();
      if (!response.ok || !result?.success || !result.data?.effectiveStatus) throw new Error("Access unavailable");
      if (stopped) return;
      failures = 0;
      update({ websiteActive: result.data.effectiveStatus === "active", modules: result.data.modules || {} });
    } catch {
      if (stopped) return;
      const retrying = ++failures <= 3;
      update({ websiteActive: false, modules: {}, error: true, retrying });
      if (!retrying) return;
    }
    if (!stopped) timer = browser.setTimeout(load, 10_000);
  }
  load();
  return stop;
}
