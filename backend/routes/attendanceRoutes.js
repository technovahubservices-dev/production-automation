const express = require('express');
const Worker = require('../models/Worker');
const AttendanceSession = require('../models/AttendanceSession');
const { protect } = require('../middleware/authMiddleware');
const { biometricServiceAuth } = require('../middleware/biometricServiceAuth');
const { requireClientModule, requireClientWebsiteAccess, requireStarlitWebsiteAccess } = require('../middleware/clientAccessMiddleware');
const { ingest, indiaDate, summarize } = require('../services/attendanceService');
const { getCheckedInWorkers } = require('../services/attendanceEligibility');
const router = express.Router();
router.get('/checked-in-workers', protect, requireStarlitWebsiteAccess, async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const now = new Date();
    const workers = await getCheckedInWorkers({ now });
    res.json({ success: true, data: workers, attendanceDate: indiaDate(now), timezone: 'Asia/Kolkata' });
  } catch {
    res.status(503).json({ success: false, message: 'Unable to load checked-in employees. Please retry.' });
  }
});
async function lookupEmployee(req, res, allowPrefix = false) {
  res.set('Cache-Control', 'no-store');
  try {
    const id = req.params.employeeId ?? req.query.employeeId;
    const employeeId = typeof id === 'string' ? id.trim().toUpperCase() : '';
    const worker = employeeId && await Worker.findOne({ employeeId, status: 'Active' })
      .select('employeeId name status').lean();
    if (!worker) {
      if (!allowPrefix) return res.status(404).json({ success: false, message: 'Active Starlit employee not found.' });
      const escaped = employeeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const prefix = employeeId && await Worker.exists({ employeeId: { $regex: '^' + escaped }, status: 'Active' });
      return res.json({ success: true, data: null, match: prefix ? 'prefix' : 'none' });
    }
    res.json({ success: true, data: { workerId: String(worker._id), employeeId: worker.employeeId, name: worker.name, status: worker.status } });
  } catch { res.status(500).json({ success: false, message: 'Employee lookup failed.' }); }
}
router.get('/employees', protect, requireClientModule('attendance'), (req, res) => lookupEmployee(req, res, true));
router.get('/employees/:employeeId', biometricServiceAuth, requireClientWebsiteAccess, (req, res) => lookupEmployee(req, res));
router.post('/biometric', biometricServiceAuth, requireClientWebsiteAccess, async (req, res) => {
  try { res.json({ success: true, data: await ingest(req.body) }); }
  catch (error) { res.status(error.status || 503).json({ success: false, message: error.status ? error.message : 'Attendance unavailable. A MongoDB replica set is required; delivery will retry.' }); }
});
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
router.get('/', protect, requireClientModule('attendance'), async (req, res) => {
  try {
    const { date, month, employeeId, status } = req.query;
    if (date && month || date !== undefined && !validDate(date) || month !== undefined && (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) ||
        employeeId !== undefined && typeof employeeId !== 'string' || status !== undefined && !['Checked In', 'Checked Out'].includes(status))
      return res.status(400).json({ success: false, message: 'Provide a valid date or month and attendance filters.' });
    const today = indiaDate();
    if (req.user.role !== 'superadmin' && (month !== undefined || date !== undefined && date !== today))
      return res.status(403).json({ success: false, message: 'Only superadmins can view historical or monthly attendance.' });
    const attendanceDate = month ? { $gte: `${month}-01`, $lte: `${month}-31` } : date || today;
    const filter = { attendanceDate };
    if (employeeId) filter.employeeId = employeeId.trim().toUpperCase();
    if (status) filter.status = status;
    const rows = await AttendanceSession.find(filter).sort({ checkIn: 1 }).lean();
    // Open overnight sessions may have a check-in date outside the chosen report period.
    const openFilter = { status: 'Checked In' };
    if (employeeId) openFilter.employeeId = employeeId.trim().toUpperCase();
    const openSessions = req.user.role === 'superadmin' ? await AttendanceSession.find(openFilter).sort({ checkIn: 1 }).lean() : [];
    const employees = await Worker.find({ status: 'Active', ...(employeeId ? { employeeId: employeeId.trim().toUpperCase() } : {}) }).select('employeeId name').lean();
    res.json({ success: true, data: rows, summary: summarize(rows), openSessions, employees, generatedAt: new Date(), timezone: 'Asia/Kolkata' });
  } catch { res.status(500).json({ success: false, message: 'Unable to load attendance.' }); }
});
module.exports = router;
