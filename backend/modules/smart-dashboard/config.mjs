export const databaseName = "starlit_analytics";

export const config = {
  uploadMB: 4,
  expandedMB: 24,
  maxRows: 10000,
  maxColumns: 64,
  maxSheets: 20,
  maxCells: 150000,
  maxQueue: 2,
  timeout: 90000,
  uploadTimeout: 60000,
  queryTimeout: 10000,
};

export const jobLifetime = config.maxQueue * config.timeout + 30000;
