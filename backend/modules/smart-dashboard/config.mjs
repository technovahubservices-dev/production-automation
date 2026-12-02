export const databaseName = "starlit_analytics";
export const MiB = 1024 * 1024;

function setting(name, fallback, min, max) {
  const key = "SMART_DASHBOARD_" + name;
  const raw = process.env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(key + " must be an integer between " + min + " and " + max + ".");
  }
  return value;
}

export const config = Object.freeze({
  uploadMB: setting("MAX_UPLOAD_MB", 4, 1, 50),
  expandedMB: setting("MAX_EXPANDED_MB", 24, 1, 250),
  maxRows: setting("MAX_ROWS", 10000, 1, 200000),
  maxCells: setting("MAX_CELLS", 150000, 1, 5000000),
  timeout: setting("PROCESSING_TIMEOUT_MS", 90000, 1000, 300000),
  batchSize: setting("BATCH_SIZE", 500, 1, 2000),
  storedMB: setting("MAX_STORED_MB", 64, 1, 512),
  maxColumns: 64,
  maxSheets: 20,
  maxQueue: 2,
  uploadTimeout: setting("UPLOAD_TIMEOUT_MS", 240000, 1000, 290000),
  queryTimeout: setting("QUERY_TIMEOUT_MS", 15000, 1000, 90000),
});

export const jobLifetime = config.maxQueue * config.timeout + 30000;
export const uploadLimits = {
  maxUploadBytes: config.uploadMB * MiB,
  maxExpandedBytes: config.expandedMB * MiB,
  maxStoredBytes: config.storedMB * MiB,
  maxRows: config.maxRows,
  maxCells: config.maxCells,
  maxColumns: config.maxColumns,
  maxSheets: config.maxSheets,
  processingTimeoutMs: config.timeout,
  uploadTimeoutMs: config.uploadTimeout,
  batchSize: config.batchSize,
  maxWaitingJobs: config.maxQueue - 1,
};
