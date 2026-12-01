export const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");

// Login stores a bearer JWT. Authenticated requests share its header and response handling.
export async function authenticatedJson(path, { body, signal } = {}) {
  const token = localStorage.getItem("token");
  if (!token) {
    throw Object.assign(new Error("Sign in again to continue."), { status: 401, code: "AUTHENTICATION_REQUIRED" });
  }
  const response = await fetch(API_URL + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: "Bearer " + token,
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(data?.message || "The API request failed."), { status: response.status, code: data?.code });
  }
  if (!data) throw new Error("The API returned an invalid response.");
  return data;
}
