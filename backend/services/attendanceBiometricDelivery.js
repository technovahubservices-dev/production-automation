const crypto = require('node:crypto');
const { ingest } = require('./attendanceService');

// SecureVerify's per-worker outbox lease and retry schedule, using local ingestion.
function attendanceBiometricDelivery({ DeliveryLease, VerificationSession }) {
  async function deliverWorker(workerId) {
    const owner = crypto.randomUUID();
    try {
      await DeliveryLease.findOneAndUpdate({ _id: workerId, until: { $lte: new Date() } },
        { $set: { owner, until: new Date(Date.now() + 30_000) } }, { upsert: true });
    } catch (error) {
      if (error.code === 11000) return;
      throw error;
    }
    try {
      const item = await VerificationSession.findOne({ delivery: 'pending', 'event.workerId': workerId }).sort({ 'event.sequence': 1 });
      if (!item || item.nextAttemptAt > new Date()) return;
      try {
        const result = await ingest(item.event);
        await VerificationSession.updateOne({ _id: item._id, delivery: 'pending' }, { $set: {
          delivery: result.accepted ? 'delivered' : 'rejected', deliveryResult: result, lastError: '',
        }, $inc: { attempts: 1 } });
      } catch (error) {
        const delay = Math.min(60_000, 1000 * 2 ** Math.min(item.attempts, 6));
        await VerificationSession.updateOne({ _id: item._id, delivery: 'pending' }, { $set: {
          lastError: error.message, nextAttemptAt: new Date(Date.now() + delay),
        }, $inc: { attempts: 1 } });
      }
    } finally {
      await DeliveryLease.updateOne({ _id: workerId, owner }, { $set: { until: new Date(0) } });
    }
  }

  function startDeliveryLoop() {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const workers = await VerificationSession.distinct('event.workerId', { delivery: 'pending' });
        for (const worker of workers) await deliverWorker(worker);
      } catch (error) {
        console.error('Attendance delivery:', error.message);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 2000);
    timer.unref();
    return () => clearInterval(timer);
  }
  return { deliverWorker, startDeliveryLoop };
}

module.exports = { attendanceBiometricDelivery };
