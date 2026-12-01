import { useEffect, useRef, useState } from 'react';
import { startAuthentication, startRegistration, WebAuthnAbortService } from '@simplewebauthn/browser';
import { API_URL } from '../config/api';
import { attachCamera, cameraError, hasVideoFrame } from '../utils/attendanceCamera';

const verificationUrl = `${API_URL}/api/attendance/verification`;
const modelUrl = `${import.meta.env.BASE_URL}attendance-models`;
let faceModels;

function loadFaceModels() {
  faceModels ??= import('face-api.js').then(async face => {
    await Promise.all([face.nets.tinyFaceDetector, face.nets.faceLandmark68Net, face.nets.faceRecognitionNet]
      .map(model => model.loadFromUri(modelUrl)));
    return face;
  }).catch(error => { faceModels = undefined; throw error; });
  return faceModels;
}

async function api(path, body, signal) {
  const response = await fetch(`${verificationUrl}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${localStorage.getItem('token')}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.message || 'Biometric attendance is unavailable.');
  return data;
}

function stopStream(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

function clearCamera(attempt, stream) {
  attempt.current++;
  stopStream(stream.current);
  stream.current = null;
}

export default function AttendanceBiometrics({ user, onRecorded }) {
  const admin = ['admin', 'superadmin'].includes(user?.role);
  const video = useRef(null);
  const stream = useRef(null);
  const cameraAttempt = useRef(0);
  const face = useRef(null);
  const request = useRef(null);
  const [available, setAvailable] = useState(false);
  const [availabilityMessage, setAvailabilityMessage] = useState('Connecting to biometric attendance…');
  const [mode, setMode] = useState('attendance');
  const [employeeId, setEmployeeId] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [attendance, setAttendance] = useState(null);
  const receipt = attendance?.receipt;
  const pending = attendance?.state === 'pending';

  useEffect(() => {
    const controller = new AbortController();
    api('/status', undefined, controller.signal).then(() => setAvailable(true)).catch(e => {
      if (!controller.signal.aborted) setAvailabilityMessage(e.message);
    });
    return () => {
      controller.abort();
      clearCamera(cameraAttempt, stream);
      if (request.current) {
        request.current.abort();
        WebAuthnAbortService.cancelCeremony();
      }
    };
  }, []);

  useEffect(() => {
    if (!pending || !receipt) return;
    const controller = new AbortController();
    let timer;
    const poll = async () => {
      try {
        const data = await api(`/receipt/${encodeURIComponent(receipt)}`, undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (data.attendance.state !== 'pending') {
          setAttendance(data.attendance);
          if (data.attendance.state === 'delivered') onRecorded();
          return;
        }
      } catch { /* The backend continues delivery while this receipt is pending. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2500);
    };
    timer = setTimeout(poll, 2500);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [pending, receipt, onRecorded]);

  function stopCamera() {
    clearCamera(cameraAttempt, stream);
    if (video.current) video.current.srcObject = null;
    setCameraReady(false);
    setCameraStarting(false);
  }

  async function startCamera() {
    stopCamera();
    const attempt = cameraAttempt.current;
    setCameraStarting(true);
    setError('');
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('Camera access requires HTTPS or localhost.');
      const camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      if (attempt !== cameraAttempt.current) { stopStream(camera); return; }
      stream.current = camera;
      for (const track of camera.getVideoTracks()) {
        track.onended = () => {
          if (attempt !== cameraAttempt.current) return;
          stopCamera();
          setError('Camera disconnected. Restart the camera to continue.');
        };
      }
      const [, models] = await Promise.all([attachCamera(video.current, camera), loadFaceModels().catch(() => {
        throw new Error('Face models could not load. Check that the attendance model assets are available.');
      })]);
      if (attempt !== cameraAttempt.current) return;
      face.current = models;
      setCameraReady(true);
      setCameraStarting(false);
    } catch (e) {
      if (attempt !== cameraAttempt.current) return;
      stopCamera();
      setError(cameraError(e));
    }
  }

  function liveFrame() {
    return hasVideoFrame(video.current) && stream.current?.getVideoTracks().some(track => track.readyState === 'live' && !track.muted);
  }

  async function captureDescriptor() {
    if (!face.current || !liveFrame()) throw new Error('No live camera frame. Restart the camera and try again.');
    const attempt = cameraAttempt.current;
    const detector = new face.current.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
    const faces = await face.current.detectAllFaces(video.current, detector).withFaceLandmarks().withFaceDescriptors();
    if (attempt !== cameraAttempt.current || !liveFrame()) throw new Error('Camera frames were interrupted. Restart the camera and try again.');
    if (!faces.length) throw new Error('No clear face detected. Face the camera in even lighting.');
    if (faces.length > 1) throw new Error('Only the employee should be visible in the camera frame.');
    return Array.from(faces[0].descriptor);
  }

  async function run(operation) {
    if (request.current || pending) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');
    setError('');
    setAttendance(null);
    try {
      await operation(employeeId.trim(), (path, body) => api(path, body, controller.signal), controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const verify = action => run(async (id, send, signal) => {
    const target = { employeeId: id, action };
    const { sessionId, ...optionsJSON } = await send('/passkey/auth/options', target);
    const response = await startAuthentication({ optionsJSON });
    await send('/passkey/auth/verify', { ...target, sessionId, response });
    const faceDescriptor = await captureDescriptor();
    let result;
    try {
      result = await send('/face/verify', { ...target, sessionId, faceDescriptor });
    } catch (error) {
      result = await send(`/receipt/${encodeURIComponent(sessionId)}`).catch(() => null);
      if (!result) throw error;
    }
    if (signal.aborted) return;
    setAttendance(result.attendance);
    stopCamera();
    if (result.attendance.state === 'delivered') onRecorded();
  });

  const enroll = () => run(async (id, send, signal) => {
    const faceDescriptor = await captureDescriptor();
    const result = await send('/enroll', { employeeId: id, faceDescriptor });
    if (!signal.aborted) { setMessage(result.message); stopCamera(); }
  });

  const register = () => run(async (id, send, signal) => {
    const { sessionId, ...optionsJSON } = await send('/passkey/register/options', { employeeId: id });
    const response = await startRegistration({ optionsJSON });
    const result = await send('/passkey/register/verify', { employeeId: id, sessionId, response });
    if (!signal.aborted) setMessage(result.message);
  });

  const locked = busy || pending;
  const ready = cameraReady && !cameraStarting && Boolean(employeeId.trim()) && !locked;
  return <section className="attendanceBiometrics" aria-labelledby="biometric-attendance-title">
    <h2 id="biometric-attendance-title">Biometric attendance</h2>
    {!available ? <p role="status">{availabilityMessage}</p> : <div className="attendanceBiometricGrid">
      <div className="attendanceBiometricCamera">
        <div className="attendanceCameraFrame">
          <video ref={video} autoPlay muted playsInline aria-label="Live camera preview" onError={() => {
            if (!stream.current) return;
            stopCamera(); setError('Camera playback failed. Restart the camera.');
          }} />
          {!cameraReady && <span>{cameraStarting ? 'Starting camera and loading face models…' : 'Camera preview'}</span>}
        </div>
        <div className="attendanceControls attendanceBiometricActions">
          <button type="button" disabled={locked} onClick={cameraStarting || cameraReady ? stopCamera : startCamera}>
            {cameraStarting || cameraReady ? 'Stop camera' : 'Start camera'}
          </button>
        </div>
      </div>
      <div className="attendanceBiometricWorkflow">
        <div className="attendanceControls attendanceBiometricActions">
          <label>Employee ID<input autoComplete="off" autoCapitalize="characters" disabled={locked} value={employeeId} onChange={event => {
            setEmployeeId(event.target.value.toUpperCase()); setMessage(''); setError(''); setAttendance(null);
          }} /></label>
          {admin && <button type="button" aria-pressed={mode === 'enroll'} disabled={locked} onClick={() => {
            setMode(mode === 'enroll' ? 'attendance' : 'enroll'); setMessage(''); setError(''); setAttendance(null);
          }}>{mode === 'enroll' ? 'Back to attendance' : 'Enroll Face'}</button>}
        </div>
        <p>{mode === 'enroll' ? 'Capture the employee’s face, then register their passkey on the device they will use.' : 'Start the camera and enter your employee ID, then use your passkey and face to record attendance.'}</p>
        <div className="attendanceControls attendanceBiometricActions">
          {mode === 'enroll' && admin ? <>
            <button type="button" className="attendancePrimary" disabled={!ready} onClick={enroll}>Save face enrollment</button>
            <button type="button" disabled={locked || !employeeId.trim()} onClick={register}>Register employee passkey</button>
          </> : <>
            <button type="button" className="attendancePrimary" disabled={!ready} onClick={() => verify('CHECK_IN')}>Check In</button>
            <button type="button" disabled={!ready} onClick={() => verify('CHECK_OUT')}>Check Out</button>
          </>}
        </div>
        {busy && <p role="status">Verification in progress…</p>}
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {attendance && <p role={attendance.state === 'rejected' ? 'alert' : 'status'}>
          {pending ? 'Identity verified. Attendance delivery is pending.' : attendance.result?.message}
        </p>}
      </div>
    </div>}
  </section>;
}
