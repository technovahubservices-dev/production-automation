# Local server-side face inference POC

This isolated prototype reads enrolled templates from `BIOMETRIC_MONGO_URI` and never writes to MongoDB. It is bound to `127.0.0.1`, accepts image bytes (not browser-generated descriptors), and uses the exact pinned face-api.js 0.22.2 recognition weights used by the Attendance page. It does not mount into the Starlit app or change the production workflow.

## Run

Requires a locally running biometric MongoDB, Node.js with compatible native TensorFlow.js Node and node-canvas dependencies, and existing prepared model files under `frontend/public/attendance-models`. From this directory:

```powershell
npm install
$env:BIOMETRIC_MONGO_URI = '<local biometric Mongo URI>'
npm test
npm start
```

The endpoint is `POST http://127.0.0.1:5055/verify/EMPLOYEE_ID` with an `image/jpeg` or `image/png` body. Response data contains only match status, face count, latency, and process CPU/RAM deltas. It never returns or logs a descriptor. Input images are held in memory and are not written to disk.

This endpoint is a local experiment, not an attendance endpoint. It has no liveness detector and does not authorize attendance. Its match threshold is the current native route threshold (0.48); the threshold is not independently calibrated by this POC.

## Model identity and licensing

The descriptor model is face-api.js `faceRecognitionNet`, from the pinned `face_recognition_model-weights_manifest.json` and `face_recognition_model-shard1/2` in `frontend/scripts/attendance-models.lock.json`. The network emits 128-value descriptors. The same detector and landmark models are loaded so server-side crops follow the existing enrollment pipeline.

The face-api.js code is MIT, but the upstream maintainer notes that the face-recognition weights derive from dlib. The dlib model author states their weight file is public domain, while documenting training data derived partly from VGG Face, FaceScrub and web-scraped images. Oxford describes VGG-Face model use as non-commercial research. Consequently, this POC cannot confirm commercial clearance for the exact recognition checkpoint or all training-data rights. Legal review or a replacement model with a clear commercial license is a Stage 2 blocker.

## MiniFASNet follow-up

MiniFASNet is not loaded here. The upstream Silent-Face-Anti-Spoofing repository provides PyTorch code/checkpoints and declares Apache-2.0. For Node, a practical integration candidate is an ONNX-exported MiniFASNet model with `onnxruntime-node`; the exact exporter, artifact hash, preprocessing, label order, and model license must be pinned and reviewed. Keep PAD isolated behind an interface and evaluate against printed photos, screen replays, recorded video, lighting variation, and the actual tablet/camera. The upstream README reports compact model/FLOP figures but warns results vary by camera and scene; it does not establish production false-accept rates for Starlit. This POC therefore makes no liveness claim.

## Limits

The local biometric MongoDB and captures are not bundled. Without that database and consented camera images from both enrolled employees, only parser, matcher and API failure-path tests can run; the two real identity matches and meaningful inference benchmarks remain unverified.
