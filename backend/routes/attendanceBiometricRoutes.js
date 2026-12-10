const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const webauthn = require('@simplewebauthn/server');
const Worker = require('../models/Worker');
const { protect, superAdminOnly } = require('../middleware/authMiddleware');
const { requireClientModule } = require('../middleware/clientAccessMiddleware');

const normalizeId = value => typeof value === 'string' ? value.trim().toUpperCase() : '';
const validAction = value => ['CHECK_IN', 'CHECK_OUT'].includes(value);
const validDescriptor = value => Array.isArray(value) && value.length === 128 && value.every(Number.isFinite);
const operatorIdleMs = 15 * 60_000;
const fail = (res, message, status = 400) => res.status(status).json({ ok: false, message });

function expiredAttendanceSession(req, res) {
  const message = 'Attendance session expired. Sign in again.';
  // An authorized status probe can report expiry without granting a new session.
  if (req.method === 'GET' && /^\/status\/?$/i.test(req.path)) {
    return res.json({ ok: true, requiresSignIn: true, message });
  }
  return res.status(401).json({ ok: false, code: 'ATTENDANCE_SESSION_EXPIRED', message });
}

// Retain compatibility with SecureVerify credentials encoded by its original prototype.
function credentialId(credential) {
  if (credential.format === 'base64url-v1') return credential.credentialID;
  const decoded = Buffer.from(credential.credentialID, 'base64url').toString('utf8');
  return /^[A-Za-z0-9_-]+$/.test(decoded) && Buffer.from(decoded).toString('base64url') === credential.credentialID
    ? decoded : credential.credentialID;
}

async function activeWorker(employeeId, workerId) {
  const worker = await Worker.findOne({ employeeId, status: 'Active' }).select('name').lean();
  return worker && (workerId === undefined || workerId === String(worker._id)) ? worker : null;
}

function createAttendanceBiometricRoutes({ connection, models, delivery, config }) {
  const { AttendanceOperator, Employee, VerificationSession, AuditLog } = models;
  const { rpID, rpName, origins } = config;
  const router = express.Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, protect, superAdminOnly, requireClientModule('attendance'));
  router.use(rateLimit({ windowMs: 60_000, limit: 120, keyGenerator: req => String(req.user._id),
    standardHeaders: true, legacyHeaders: false, handler: (_req, res) => fail(res, 'Too many verification requests. Try again in a minute.', 429) }));
  router.use(async (req, res, next) => {
    if (connection.readyState !== 1) return fail(res, 'Biometric attendance is temporarily unavailable.', 503);
    // protect already verified this bearer token and checked the current account.
    const token = req.get('Authorization').split(' ')[1];
    const { iat, exp } = jwt.decode(token);
    const now = new Date();
    const cutoff = new Date(now.getTime() - operatorIdleMs);
    if (!Number.isFinite(iat) || !Number.isFinite(exp)) return expiredAttendanceSession(req, res);
    const id = crypto.createHash('sha256').update(token).digest('hex');
    const filter = { _id: id, lastUsedAt: { $gte: cutoff } };
    const pollingReceipt = req.method === 'GET' && req.path.toLowerCase().startsWith('/receipt/');
    const active = pollingReceipt ? await AttendanceOperator.exists(filter)
      : (await AttendanceOperator.updateOne(filter, { $max: { lastUsedAt: now } })).matchedCount;
    if (!active) {
      if (pollingReceipt || iat * 1000 < cutoff.getTime()) return expiredAttendanceSession(req, res);
      const operator = await AttendanceOperator.findOneAndUpdate({ _id: id }, {
        $setOnInsert: { lastUsedAt: now, expiresAt: new Date(exp * 1000) },
      }, { upsert: true, returnDocument: 'after' });
      if (operator.lastUsedAt < cutoff) return expiredAttendanceSession(req, res);
    }
    req.attendanceOperatorSession = id;
    next();
  });
  const failedAttempts = rateLimit({ windowMs: 60_000, limit: 12, keyGenerator: req => String(req.user._id),
    skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false,
    handler: (_req, res) => fail(res, 'Too many failed verification attempts. Try again in a minute.', 429) });

  router.use((req, res, next) => {
    if (req.method === 'POST' && !req.is('application/json')) return fail(res, 'A JSON request is required.', 415);
    next();
  });

  async function newSession(req, employeeId, workerId, purpose, action, challenge) {
    const id = crypto.randomBytes(32).toString('base64url');
    await VerificationSession.create({ _id: id, accountId: String(req.user._id), operatorSession: req.attendanceOperatorSession, employeeId, workerId, purpose: `starlit-${purpose}`, action, challenge, stage: 'challenge',
      expiresAt: new Date(Date.now() + 5 * 60_000), purgeAt: new Date(Date.now() + 24 * 3600_000) });
    return id;
  }

  async function consumeSession(req, purpose, stage) {
    const { sessionId, employeeId, workerId, action } = req.body;
    if (typeof sessionId !== 'string' || (workerId !== undefined && typeof workerId !== 'string') || (purpose === 'authenticate' && !validAction(action))) return null;
    return VerificationSession.findOneAndUpdate({ _id: sessionId, accountId: String(req.user._id),
      operatorSession: req.attendanceOperatorSession, employeeId: normalizeId(employeeId),
      ...(workerId !== undefined && { workerId }), purpose: `starlit-${purpose}`, action: purpose === 'register' ? 'VERIFY' : action, stage, expiresAt: { $gt: new Date() } },
    { $set: { stage: 'processing' } }, { returnDocument: 'after' });
  }

  router.get('/status', (_req, res) => res.json({ ok: true }));
  router.get('/enrollment', async (req, res) => {
    const employeeId = normalizeId(req.query.employeeId);
    const worker = await activeWorker(employeeId, req.query.workerId);
    if (!worker) return fail(res, 'Active Starlit employee not found.', 404);
    const enrollment = await Employee.findOne({ employeeId, starlitWorkerId: String(worker._id) }).select('faceDescriptor').lean();
    res.json({ ok: true, enrolled: validDescriptor(enrollment?.faceDescriptor) });
  });

  router.post('/enroll', async (req, res) => {
    const { faceDescriptor, replaceExisting = false } = req.body;
    const employeeId = normalizeId(req.body.employeeId);
    if (!employeeId || !validDescriptor(faceDescriptor) || typeof replaceExisting !== 'boolean') {
      return fail(res, 'Employee ID and a face descriptor are required.');
    }
    const worker = await activeWorker(employeeId, req.body.workerId);
    if (!worker) return fail(res, 'Active Starlit employee not found.', 404);
    const starlitWorkerId = String(worker._id);
    const existing = await Employee.findOne({ employeeId }).select('starlitWorkerId faceDescriptor enrollmentRevision').lean();
    if (existing?.starlitWorkerId && existing.starlitWorkerId !== starlitWorkerId) {
      return fail(res, 'The employee mapping changed. Review the enrollment.', 409);
    }
    const enrolled = existing?.starlitWorkerId === starlitWorkerId && validDescriptor(existing.faceDescriptor);
    if (enrolled !== replaceExisting) {
      return fail(res, enrolled ? 'A face is already enrolled. Choose Replace face to update it.' : 'Enrollment changed. Select the employee again.', 409);
    }
    const enrollmentRevision = crypto.randomUUID();
    await connection.transaction(async session => {
      const fields = { employeeId, name: worker.name, faceDescriptor, starlitWorkerId, enrollmentRevision };
      if (existing) {
        const updated = await Employee.updateOne({
          _id: existing._id, starlitWorkerId: existing.starlitWorkerId ?? null,
          enrollmentRevision: existing.enrollmentRevision ?? null,
          faceDescriptor: existing.faceDescriptor ?? null,
        }, { $set: fields }, { session, runValidators: true });
        if (!updated.matchedCount) throw Object.assign(new Error('Enrollment changed. Select the employee again.'), { status: 409 });
      } else {
        await Employee.create([fields], { session });
      }
      await AuditLog.create([{ employeeId, eventId: enrollmentRevision, accountId: String(req.user._id), result: 'GRANTED',
        reason: enrolled ? 'FACE_REENROLLED' : 'FACE_ENROLLED' }], { session });
    });
    res.json({ ok: true, message: 'Face enrolled successfully.' });
  });

  router.post('/passkey/register/options', async (req, res) => {
    const employeeId = normalizeId(req.body.employeeId);
    const worker = await activeWorker(employeeId, req.body.workerId);
    const employee = worker && await Employee.findOne({ employeeId, starlitWorkerId: String(worker._id) });
    if (!employee || employee.faceDescriptor.length !== 128) return fail(res, 'Enroll an active employee’s face first.', 404);
    const options = await webauthn.generateRegistrationOptions({ rpName, rpID, userName: employeeId, userDisplayName: employee.name,
      userID: new TextEncoder().encode(employeeId), attestationType: 'none', authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      excludeCredentials: employee.credentials.map(c => ({ id: credentialId(c), transports: c.transports })) });
    const sessionId = await newSession(req, employeeId, String(worker._id), 'register', 'VERIFY', options.challenge);
    res.json({ ...options, sessionId });
  });

  router.post('/passkey/register/verify', async (req, res) => {
    const session = await consumeSession(req, 'register', 'challenge');
    if (!session) return fail(res, 'Registration expired, was used, or belongs to another account or employee.', 401);
    const verification = await webauthn.verifyRegistrationResponse({ response: req.body.response, expectedChallenge: session.challenge,
      expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true }).catch(() => null);
    if (!verification?.verified || !verification.registrationInfo) return fail(res, 'Passkey registration failed.', 401);
    const worker = session.workerId && await activeWorker(session.employeeId, session.workerId);
    if (!worker) return fail(res, 'Active Starlit employee not found.', 404);
    const { credential } = verification.registrationInfo;
    const encodedId = Buffer.from(credential.id).toString('base64url');
    const updated = await Employee.updateOne({ employeeId: session.employeeId, starlitWorkerId: String(worker._id),
      'credentials.credentialID': { $nin: [credential.id, encodedId] } }, { $push: { credentials: {
      credentialID: credential.id, format: 'base64url-v1', publicKey: Buffer.from(credential.publicKey),
      counter: credential.counter, transports: req.body.response.response?.transports || [],
    } } }, { runValidators: true });
    if (!updated.matchedCount) return fail(res, 'Passkey already registered or employee mapping changed.', 409);
    await VerificationSession.updateOne({ _id: session._id }, { $set: { stage: 'complete' } });
    res.json({ ok: true, message: 'Employee passkey registered.' });
  });

  router.post('/passkey/auth/options', failedAttempts, async (req, res) => {
    const employeeId = normalizeId(req.body.employeeId);
    const { action } = req.body;
    if (!validAction(action)) return fail(res, 'Choose Check In or Check Out.');
    const worker = await activeWorker(employeeId, req.body.workerId);
    const employee = worker && await Employee.findOne({ employeeId, starlitWorkerId: String(worker._id) });
    if (!validDescriptor(employee?.faceDescriptor)) return fail(res, 'Face enrollment required.', 404);
    if (!employee.credentials.length) return fail(res, 'Register the employee’s passkey first.', 404);
    const options = await webauthn.generateAuthenticationOptions({ rpID, userVerification: 'required',
      allowCredentials: employee.credentials.map(c => ({ id: credentialId(c), transports: c.transports })) });
    const sessionId = await newSession(req, employeeId, String(worker._id), 'authenticate', action, options.challenge);
    res.json({ ...options, sessionId });
  });

  router.post('/passkey/auth/verify', failedAttempts, async (req, res) => {
    const session = await consumeSession(req, 'authenticate', 'challenge');
    if (!session) return fail(res, 'Authentication expired, was used, or the account, employee or action changed.', 401);
    const worker = session.workerId && await activeWorker(session.employeeId, session.workerId);
    if (!worker) return fail(res, 'Active Starlit employee not found.', 404);
    const employee = await Employee.findOne({ employeeId: session.employeeId, starlitWorkerId: session.workerId });
    const credential = employee?.credentials.find(c => credentialId(c) === req.body.response?.id);
    if (!credential) return fail(res, 'Credential does not belong to this employee.', 401);
    const id = credentialId(credential);
    const verified = await webauthn.verifyAuthenticationResponse({ response: req.body.response, expectedChallenge: session.challenge,
      expectedOrigin: origins, expectedRPID: rpID, requireUserVerification: true,
      credential: { id, publicKey: credential.publicKey, counter: credential.counter, transports: credential.transports },
    }).catch(() => null);
    if (!verified?.verified) return fail(res, 'Passkey authentication failed.', 401);
    const updated = await Employee.updateOne({ _id: employee._id, credentials: { $elemMatch: { credentialID: credential.credentialID, counter: credential.counter } } },
      { $set: { 'credentials.$.counter': verified.authenticationInfo.newCounter, 'credentials.$.credentialID': id, 'credentials.$.format': 'base64url-v1' } });
    if (!updated.matchedCount) return fail(res, 'Credential changed. Authenticate again.', 409);
    await VerificationSession.updateOne({ _id: session._id, stage: 'processing' }, { $set: { stage: 'face', expiresAt: new Date(Date.now() + 60_000) } });
    res.json({ ok: true });
  });

  const receipt = item => ({ state: item.delivery, result: item.deliveryResult, receipt: item._id });
  router.post('/face/verify', failedAttempts, async (req, res) => {
    const { faceDescriptor } = req.body;
    if (!validDescriptor(faceDescriptor)) return fail(res, 'A face descriptor is required.');
    const session = await consumeSession(req, 'authenticate', 'face');
    if (!session) return fail(res, 'A fresh passkey verification for this employee and action is required.', 401);
    const worker = session.workerId && await activeWorker(session.employeeId, session.workerId);
    if (!worker) return fail(res, 'Active Starlit employee not found.', 404);
    const employee = await Employee.findOne({ employeeId: session.employeeId, starlitWorkerId: session.workerId });
    if (!employee || employee.faceDescriptor.length !== 128) return fail(res, 'Linked face template not found.', 404);
    const matched = Math.hypot(...faceDescriptor.map((value, i) => value - employee.faceDescriptor[i])) <= 0.48;
    await AuditLog.create({ employeeId: session.employeeId, accountId: String(req.user._id), eventId: session._id, result: matched ? 'GRANTED' : 'DENIED',
      reason: matched ? 'FACE_MATCH' : 'FACE_MISMATCH' });
    if (!matched) {
      await VerificationSession.updateOne({ _id: session._id }, { $set: { stage: 'failed' } });
      return fail(res, 'Face does not match the registered employee.', 401);
    }
    await connection.transaction(async dbSession => {
      const linked = await Employee.findOneAndUpdate({ _id: employee._id, starlitWorkerId: employee.starlitWorkerId,
        faceDescriptor: Array.from(employee.faceDescriptor) }, { $inc: { attendanceSequence: 1 } }, { returnDocument: 'after', session: dbSession });
      if (!linked) throw Object.assign(new Error('Enrollment changed. Verify again.'), { status: 409 });
      await VerificationSession.updateOne({ _id: session._id, stage: 'processing' }, { $set: { stage: 'complete', delivery: 'pending', event: {
        eventId: crypto.randomUUID(), workerId: linked.starlitWorkerId, employeeId: session.employeeId, sequence: linked.attendanceSequence,
        action: session.action, verifiedAt: new Date().toISOString(), checks: { passkey: true, face: true }, demoMode: false,
      } }, $unset: { purgeAt: 1 } }, { session: dbSession });
    });
    try { await delivery.deliverWorker(employee.starlitWorkerId); }
    catch (error) { console.error('Initial attendance delivery:', error.message); }
    res.json({ ok: true, attendance: receipt(await VerificationSession.findById(session._id)) });
  });

  router.get('/receipt/:id', async (req, res) => {
    const item = await VerificationSession.findOne({ _id: req.params.id, accountId: String(req.user._id), stage: 'complete',
      delivery: { $in: ['pending', 'delivered', 'rejected'] } });
    if (!item) return fail(res, 'Attendance receipt not found.', 404);
    res.json({ ok: true, attendance: receipt(item) });
  });

  router.use((error, _req, res, _next) => {
    if (error.code === 11000) return fail(res, 'The employee mapping or passkey already exists. Review the enrollment.', 409);
    if (error.status === 409) return fail(res, error.message, 409);
    console.error('Attendance verification failed:', error.name);
    return fail(res, 'Verification could not be completed. Please retry.', 503);
  });
  return router;
}

module.exports = { createAttendanceBiometricRoutes };
