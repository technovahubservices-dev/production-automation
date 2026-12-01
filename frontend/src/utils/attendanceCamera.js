export const hasVideoFrame = video => !!video && !video.paused && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;

export function cameraError(error) {
  return ({
    NotAllowedError: 'Camera access was denied. Allow camera permission for this site in your browser settings.',
    NotFoundError: 'No camera was found. Connect a camera and retry.',
    NotReadableError: 'The camera could not be read. Close other apps using it and retry.',
    OverconstrainedError: 'The camera does not support the requested settings. Try another device.',
    SecurityError: 'Camera access is blocked by the browser or site permissions policy.',
  })[error.name] || error.message || 'The camera could not start.';
}

export async function attachCamera(video, stream, timeoutMs = 12000) {
  if (!video) throw new Error('Camera preview is unavailable. Reload and retry.');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  let timer, poll, frame, expired = false;
  try {
    await Promise.race([
      (async () => {
        await video.play();
        if (expired) return;
        await new Promise(resolve => {
          if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(resolve);
          else poll = setInterval(() => { if (hasVideoFrame(video) && video.currentTime > 0) resolve(); }, 50);
        });
        if (!hasVideoFrame(video)) throw new Error('Camera playback has no usable video frame. Retry the camera.');
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Camera opened but no video frames arrived. Close other camera apps, check the device, and retry.')), timeoutMs); }),
    ]);
  } finally {
    expired = true;
    clearTimeout(timer); clearInterval(poll);
    if (frame !== undefined) video.cancelVideoFrameCallback?.(frame);
  }
}
