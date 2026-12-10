const normalizeValue = (value) => value == null ? "" :
  String(value).normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

export const dateRoles = new Set(["date", "start", "end", "commitment", "internalCommitment", "deadline"]);

export function statusFor(value) {
  const text = normalizeValue(value).replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!text) return "Unspecified";
  if (/^(completed?|done|closed|finished|delivered|resolved)$/.test(text)) return "Completed";
  if (/^(processing|in progress|in process|ongoing|under way|underway|working|started|in review|wip)$/.test(text)) return "In progress";
  if (/^(pending|open|new|not started|waiting|queued|to do|todo|scheduled|planned|on hold)$/.test(text)) return "Pending";
  if (/^(blocked|overdue|delayed|failed)$/.test(text)) return text.charAt(0).toUpperCase() + text.slice(1);
  if (/^cancell?ed$/.test(text)) return "Cancelled";
  return "Other statuses";
}

const dayMs = 86400000;
export function parseBusinessDate(value, date1904 = false) {
  if (value instanceof Date) return Number.isFinite(+value) ? value.toISOString().slice(0, 10) : null;
  if (typeof value === "number") {
    const days = Math.floor(value);
    if (!Number.isFinite(value) || days < (date1904 ? 0 : 1) || (!date1904 && days === 60)) return null;
    const date = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31) +
      (days - (!date1904 && days > 60 ? 1 : 0)) * dayMs);
    return Number.isFinite(+date) && date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : null;
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/.exec(text);
  const dmy = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(text);
  if (!iso && !dmy) return null;
  if (iso && (+iso[4] > 23 || +iso[5] > 59 || +iso[6] > 59)) return null;
  const day = iso ? iso[3] : dmy[1].padStart(2, "0");
  const month = iso ? iso[2] : dmy[3].padStart(2, "0");
  const year = iso ? iso[1] : dmy[4];
  const key = year + "-" + month + "-" + day;
  const date = new Date(key + "T00:00:00Z");
  return +year && Number.isFinite(+date) && date.toISOString().slice(0, 10) === key ? key : null;
}

export function statusTone(status) {
  if (status === "Completed") return "green";
  if (["In progress", "Pending"].includes(status)) return "amber";
  if (["Blocked", "Overdue", "Delayed", "Failed"].includes(status)) return "red";
  return "neutral";
}
