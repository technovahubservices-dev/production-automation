import { useCallback, useEffect, useRef, useState } from 'react';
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
  if (!response.ok || !data) {
    throw Object.assign(new Error(data?.message || 'Biometric attendance is unavailable.'), { status: response.status });
  }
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

export default function AttendanceBiometrics({ onRecorded }) {
  const video = useRef(null);
  const stream = useRef(null);
  const cameraAttempt = useRef(0);
  const face = useRef(null);
  const request = useRef(null);
  const lookupRequest = useRef(null);
  const [available, setAvailable] = useState(false);
  const [availabilityMessage, setAvailabilityMessage] = useState('Connecting to biometric attendance…');
  const [mode, setMode] = useState('attendance');
  const [employeeId, setEmployeeId] = useState('');
  const [lookup, setLookup] = useState({ state: 'idle' });
  const employee = lookup.state === 'found' ? lookup.employee : null;
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [attendance, setAttendance] = useState(null);
  const receipt = attendance?.receipt;
  const pending = attendance?.state === 'pending';
  const completeAttendance = useCallback(item => {
    setAttendance(item);
    if (item.state === 'delivered') {
      setEmployeeId('');
      setLookup({ state: 'idle' });
      onRecorded();
    }
  }, [onRecorded]);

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
    const id = employeeId.trim();
    if (!id) return;
    const controller = new AbortController();
    lookupRequest.current = controller;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`${API_URL}/api/attendance/employees?employeeId=${encodeURIComponent(id)}`, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
          signal: controller.signal,
        });
        if (response.status === 404) {
          if (!controller.signal.aborted) setLookup({ state: 'missing' });
          return;
        }
        if (!response.ok) throw new Error('Employee lookup failed.');
        const { data } = await response.json();
        if (controller.signal.aborted) return;
        if (data?.status !== 'Active' || data.employeeId !== id.toUpperCase() || !data.workerId || !data.name) {
          setLookup({ state: 'missing' });
          return;
        }
        setLookup({ state: 'found', employee: data });
        const query = new URLSearchParams({ employeeId: data.employeeId, workerId: data.workerId });
        const enrollment = await api(`/enrollment?${query}`, undefined, controller.signal).catch(() => null);
        if (!controller.signal.aborted) {
          setLookup({ state: 'found', employee: { ...data, enrolled: enrollment?.enrolled ?? null } });
        }
      } catch {
        if (!controller.signal.aborted) setLookup({ state: 'error' });
      }
    }, 300);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [employeeId]);

  useEffect(() => {
    if (!pending || !receipt) return;
    const controller = new AbortController();
    let timer;
    const poll = async () => {
      try {
        const data = await api(`/receipt/${encodeURIComponent(receipt)}`, undefined, controller.signal);
        if (controller.signal.aborted) return;
        if (data.attendance.state !== 'pending') {
          completeAttendance(data.attendance);
          return;
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e.status === 401 || e.status === 403) {
          setAttendance(null);
          setError(e.message);
          return;
        }
        // The backend continues delivery while this receipt is pending.
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2500);
    };
    timer = setTimeout(poll, 2500);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [pending, receipt, completeAttendance]);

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
    if (!employee || request.current || pending) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');
    setError('');
    setAttendance(null);
    try {
      await operation({ employeeId: employee.employeeId, workerId: employee.workerId }, (path, body) => api(path, body, controller.signal), controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const verify = action => run(async (selectedEmployee, send, signal) => {
    const target = { ...selectedEmployee, action };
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
    stopCamera();
    completeAttendance(result.attendance);
  });

  const enroll = () => run(async (selectedEmployee, send, signal) => {
    const faceDescriptor = await captureDescriptor();
    const result = await send('/enroll', { ...selectedEmployee, faceDescriptor, replaceExisting: employee.enrolled });
    if (!signal.aborted) {
      setLookup({ state: 'found', employee: { ...employee, enrolled: true } });
      setMessage(result.message);
      stopCamera();
    }
  });

  const register = () => run(async (selectedEmployee, send, signal) => {
    const { sessionId, ...optionsJSON } = await send('/passkey/register/options', selectedEmployee);
    const response = await startRegistration({ optionsJSON });
    const result = await send('/passkey/register/verify', { ...selectedEmployee, sessionId, response });
    if (!signal.aborted) setMessage(result.message);
  });

  const locked = busy || pending;
  const enrollmentLoaded = typeof employee?.enrolled === 'boolean';
  const ready = cameraReady && !cameraStarting && enrollmentLoaded && !locked;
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
          <div className="attendanceEmployeeLookup">
            <label>Employee ID<input autoComplete="off" autoCapitalize="characters" disabled={locked} value={employeeId} onChange={event => {
              const id = event.target.value;
              if (id === employeeId) return;
              lookupRequest.current?.abort();
              setEmployeeId(id);
              setLookup({ state: id.trim() ? 'loading' : 'idle' });
              setMode('attendance'); setMessage(''); setError(''); setAttendance(null);
            }} /></label>
            <label>Employee Name<input readOnly value={employee?.name ?? ''} /></label>
            <div role="status" className={employee ? 'attendanceEmployeeFound' : undefined}>
              {lookup.state === 'loading' && 'Looking up employee…'}
              {employee && 'Employee found'}
              {lookup.state === 'missing' && 'Employee not found'}
              {lookup.state === 'error' && 'Employee lookup failed. Re-enter the Employee ID to retry.'}
            </div>
            {employee && <div role="status">
              {employee.enrolled === true && 'Face enrolled'}
              {employee.enrolled === false && 'Face enrollment required.'}
              {employee.enrolled === undefined && 'Checking face enrollment...'}
              {employee.enrolled === null && 'Face enrollment status is unavailable. Re-enter the Employee ID to retry.'}
            </div>}
          </div>
          <button type="button" aria-pressed={mode === 'enroll'} disabled={locked || (mode !== 'enroll' && !enrollmentLoaded)} onClick={() => {
            setMode(mode === 'enroll' ? 'attendance' : 'enroll'); setMessage(''); setError(''); setAttendance(null);
          }}>{mode === 'enroll' ? 'Back to attendance' : employee?.enrolled ? 'Replace face' : 'Enroll Face'}</button>
        </div>
        <p>{mode === 'enroll' ? 'Capture the employee’s face, then register their passkey on the device they will use.' : 'Start the camera and enter the Employee ID, then have the employee present their passkey and face to record attendance.'}</p>
        <div className="attendanceControls attendanceBiometricActions">
          {mode === 'enroll' ? <>
            <button type="button" className="attendancePrimary" disabled={!ready} onClick={() => {
              if (!employee.enrolled || window.confirm(`Replace the face enrollment for ${employee.name}?`)) void enroll();
            }}>{employee?.enrolled ? 'Save replacement face' : 'Save face enrollment'}</button>
          </> : <>
            <button type="button" className="attendancePrimary" disabled={!ready || !employee?.enrolled} onClick={() => verify('CHECK_IN')}>Check In</button>
            <button type="button" disabled={!ready || !employee?.enrolled} onClick={() => verify('CHECK_OUT')}>Check Out</button>
          </>}
          {employee?.enrolled && <button type="button" disabled={locked} onClick={register}>Register employee passkey</button>}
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
