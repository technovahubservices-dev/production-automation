'use strict';

const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { matchDescriptor, validDescriptor } = require('./recognition');

const PORT = Number(process.env.LOCAL_FACE_POC_PORT || 5055);
const HOST = '127.0.0.1';
const MODEL_DIR = path.resolve(__dirname, '../../frontend/public/attendance-models');
const MAX_CAPTURE_BYTES = 5 * 1024 * 1024;

function createApp({ faceApi, employeeCollection }) {
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => res.json({ ok: true, model: 'face-api.js-0.22.2', liveness: false }));
  app.post('/verify/:employeeId', express.raw({ type: () => true, limit: MAX_CAPTURE_BYTES }), async (req, res) => {
    if (!['image/jpeg', 'image/png'].includes(req.get('content-type')?.split(';')[0].trim().toLowerCase())) {
      return res.status(415).json({ ok: false, message: 'Use a JPEG or PNG capture.' });
    }
    const employeeId = typeof req.params.employeeId === 'string' ? req.params.employeeId.trim().toUpperCase() : '';
    if (!/^[A-Z0-9_-]{1,64}$/.test(employeeId)) return res.status(400).json({ ok: false, message: 'Invalid employee ID.' });
    if (!Buffer.isBuffer(req.body) || req.body.length < 16) return res.status(400).json({ ok: false, message: 'A JPEG or PNG image capture is required.' });
    const beforeCpu = process.cpuUsage();
    const beforeMemory = process.memoryUsage().rss;
    const started = process.hrtime.bigint();
    try {
      const employee = await employeeCollection.findOne({ employeeId }, { projection: { faceDescriptor: 1 } });
      if (!employee || !validDescriptor(employee.faceDescriptor)) return res.status(404).json({ ok: false, message: 'Enrolled template not found.' });
      let image;
      try { image = await faceApi.canvas.loadImage(req.body); }
      catch { return res.status(400).json({ ok: false, message: 'Capture is not a valid supported image.' }); }
      if (image.width < 160 || image.height < 160 || image.width > 4096 || image.height > 4096) {
        return res.status(400).json({ ok: false, message: 'Capture dimensions are outside the accepted range.' });
      }
      const detections = await faceApi.detectAllFaces(image, new faceApi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 }))
        .withFaceLandmarks().withFaceDescriptors();
      if (detections.length !== 1) return res.status(422).json({ ok: false, message: 'Capture must contain exactly one detectable face.', faceCount: detections.length });
      const descriptor = Array.from(detections[0].descriptor);
      const comparison = matchDescriptor(descriptor, employee.faceDescriptor, 0.48);
      const latencyMs = Number(process.hrtime.bigint() - started) / 1e6;
      const cpu = process.cpuUsage(beforeCpu);
      return res.json({ ok: true, matched: comparison.matched, faceCount: 1, latencyMs: Number(latencyMs.toFixed(2)),
        cpuMs: Number(((cpu.user + cpu.system) / 1000).toFixed(2)), rssDeltaBytes: process.memoryUsage().rss - beforeMemory });
    } catch (error) {
      // Error name only: request bytes and biometric values must never enter logs.
      console.error('Local face POC request failed:', error.name);
      return res.status(503).json({ ok: false, message: 'Local inference failed.' });
    } finally {
      req.body?.fill?.(0);
    }
  });
  app.use((error, _req, res, _next) => {
    if (error.type === 'entity.too.large') return res.status(413).json({ ok: false, message: 'Capture exceeds the local size limit.' });
    if (error.type === 'encoding.unsupported') return res.status(415).json({ ok: false, message: 'Use a JPEG or PNG capture.' });
    return res.status(400).json({ ok: false, message: 'Invalid capture request.' });
  });
  return app;
}

async function main() {
  if (!process.env.BIOMETRIC_MONGO_URI) throw new Error('Set BIOMETRIC_MONGO_URI to the local biometric database.');
  require('@tensorflow/tfjs-node');
  const faceApi = require('face-api.js');
  const canvas = require('canvas');
  faceApi.env.monkeyPatch({ Canvas: canvas.Canvas, Image: canvas.Image, ImageData: canvas.ImageData });
  await Promise.all([faceApi.nets.tinyFaceDetector, faceApi.nets.faceLandmark68Net, faceApi.nets.faceRecognitionNet]
    .map(model => model.loadFromDisk(MODEL_DIR)));
  const connection = await mongoose.createConnection(process.env.BIOMETRIC_MONGO_URI, { serverSelectionTimeoutMS: 5000 }).asPromise();
  const employeeCollection = connection.collection('employees'); // Raw collection read only; no schema or index initialization.
  const server = createApp({ faceApi, employeeCollection }).listen(PORT, HOST, () => {
    console.log(`Local face inference POC listening on http://${HOST}:${PORT}`);
  });
  const stop = async () => { server.close(); await connection.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (require.main === module) main().catch(error => {
  console.error('Local face POC startup failed:', error.name);
  process.exitCode = 1;
});

module.exports = { createApp };
