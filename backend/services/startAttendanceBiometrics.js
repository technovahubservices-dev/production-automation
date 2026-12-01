const mongoose = require('mongoose');
const { attendanceBiometricConfig } = require('./attendanceBiometricConfig');
const { attendanceBiometricModels } = require('./attendanceBiometricModels');
const { attendanceBiometricDelivery } = require('./attendanceBiometricDelivery');
const { createAttendanceBiometricRoutes } = require('../routes/attendanceBiometricRoutes');

async function startAttendanceBiometrics(env = process.env) {
  const config = attendanceBiometricConfig(env);
  if (!config) return null;
  const connection = mongoose.createConnection();
  try {
    await connection.openUri(config.uri);
    const hello = await connection.db.admin().command({ hello: 1 });
    if (!hello.setName && hello.msg !== 'isdbgrid') throw new Error('Biometric attendance requires a MongoDB replica set.');
    const models = attendanceBiometricModels(connection);
    await Promise.all(Object.values(models).map(model => model.init()));
    const delivery = attendanceBiometricDelivery(models);
    const router = createAttendanceBiometricRoutes({ connection, models, delivery, config });
    const stopDelivery = delivery.startDeliveryLoop();
    return { router, async close() { stopDelivery(); await connection.close(); } };
  } catch (error) {
    await connection.close();
    throw error;
  }
}

module.exports = { startAttendanceBiometrics };
