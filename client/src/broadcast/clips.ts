/*
 * Highlight clips (port of ClipCutter). Browsers have no MP4/WebM remuxer, so the clip is cut by
 * playing the recorded segment from (event − 8 s) to (event + 4 s) and re-recording it in real time.
 * It takes about 12 seconds, works offline and never uploads anything.
 */
type CapturableVideo = HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };

export const clipSupported = () => typeof MediaRecorder !== 'undefined' && ('captureStream' in HTMLVideoElement.prototype || 'mozCaptureStream' in HTMLVideoElement.prototype);

export async function cutClip(source: Blob, startSec: number, endSec: number, mimeType: string, onProgress?: (p: number) => void): Promise<Blob> {
  const url = URL.createObjectURL(source);
  const v = document.createElement('video') as CapturableVideo;
  v.src = url; v.muted = false; v.volume = 0; v.playsInline = true; v.preload = 'auto';
  try {
    await new Promise<void>((res, rej) => { v.onloadedmetadata = () => res(); v.onerror = () => rej(new Error('Recording could not be opened')); });
    // MediaRecorder files often report Infinity duration until scanned; force a scan.
    if (!Number.isFinite(v.duration)) {
      await new Promise<void>((res) => { v.ontimeupdate = () => { v.ontimeupdate = null; res(); }; v.currentTime = 1e9; });
    }
    const dur = Number.isFinite(v.duration) ? v.duration : endSec;
    const s = Math.max(0, Math.min(startSec, dur - 0.5));
    const e = Math.min(dur, Math.max(s + 0.5, endSec));
    await new Promise<void>((res) => { v.onseeked = () => res(); v.currentTime = s; });
    const stream = v.captureStream?.() ?? v.mozCaptureStream?.();
    if (!stream) throw new Error('This browser cannot cut clips; download the full recording instead.');
    const rec = new MediaRecorder(stream, { mimeType });
    const chunks: Blob[] = [];
    rec.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
    const done = new Promise<void>((res) => { rec.onstop = () => res(); });
    rec.start(500);
    await v.play();
    await new Promise<void>((res) => {
      const check = () => {
        onProgress?.(Math.min(1, (v.currentTime - s) / (e - s)));
        if (v.currentTime >= e || v.ended) { v.pause(); res(); } else requestAnimationFrame(check);
      };
      check();
    });
    rec.stop();
    await done;
    return new Blob(chunks, { type: mimeType.split(';')[0] });
  } finally {
    v.removeAttribute('src'); v.load();
    URL.revokeObjectURL(url);
  }
}
