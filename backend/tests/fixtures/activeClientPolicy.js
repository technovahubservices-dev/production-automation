const ClientAccess = require("../../models/ClientAccess");

const activeClientPolicy = {
  clientId: "starlit",
  clientName: "Starlit",
  status: "active",
  startsAt: "2000-01-01",
  expiresAt: "2099-12-31",
  updatedById: "fixture",
  updatedByName: "Fixture Operator",
  updatedByUsername: "fixture",
  modules: { attendance: true, analytics: true, workentry: true },
};

const seedActiveClientPolicy = () => ClientAccess.create(activeClientPolicy);

module.exports = { activeClientPolicy, seedActiveClientPolicy };
