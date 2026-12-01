export type MediaPermissionState = 'prompt' | 'granted' | 'denied' | 'unavailable' | 'checking';

export interface MediaPermissionsSnapshot {
  mic: MediaPermissionState;
  camera: MediaPermissionState;
  autoAttempted: boolean;
}

type Listener = (snapshot: MediaPermissionsSnapshot) => void;

const listeners = new Set<Listener>();
let currentSnapshot: MediaPermissionsSnapshot = {
  mic: 'checking',
  camera: 'checking',
  autoAttempted: false,
};

let inFlightRequest: Promise<MediaPermissionsSnapshot> | null = null;
let initializedWatchers = false;

function emit(next: Partial<MediaPermissionsSnapshot>) {
  currentSnapshot = { ...currentSnapshot, ...next };
  for (const listener of listeners) {
    listener(currentSnapshot);
  }
}

export function getMediaPermissionsSnapshot(): MediaPermissionsSnapshot {
  return currentSnapshot;
}

export function subscribeMediaPermissions(listener: Listener): () => void {
  listeners.add(listener);
  listener(currentSnapshot);
  return () => {
    listeners.delete(listener);
  };
}

function stopStream(stream: MediaStream | null | undefined) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore track cleanup errors
    }
  }
}

function classifyMediaError(err: unknown): MediaPermissionState {
  const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError' ||
    /requested device not found|no.*device/i.test(msg)
  ) {
    return 'unavailable';
  }
  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError' ||
    /permission denied|not allowed/i.test(msg)
  ) {
    return 'denied';
  }
  return 'prompt';
}

export async function queryMediaPermissions(): Promise<MediaPermissionsSnapshot> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    emit({ mic: 'unavailable', camera: 'unavailable' });
    return currentSnapshot;
  }

  let mic: MediaPermissionState = currentSnapshot.mic === 'checking' ? 'prompt' : currentSnapshot.mic;
  let camera: MediaPermissionState =
    currentSnapshot.camera === 'checking' ? 'prompt' : currentSnapshot.camera;

  if (navigator.permissions?.query) {
    const [micRes, camRes] = await Promise.allSettled([
      navigator.permissions.query({ name: 'microphone' as PermissionName }),
      navigator.permissions.query({ name: 'camera' as PermissionName }),
    ]);

    if (micRes.status === 'fulfilled') {
      mic = micRes.value.state as MediaPermissionState;
      if (!initializedWatchers) {
        micRes.value.onchange = () => {
          emit({ mic: micRes.value.state as MediaPermissionState });
        };
      }
    }
    if (camRes.status === 'fulfilled') {
      camera = camRes.value.state as MediaPermissionState;
      if (!initializedWatchers) {
        camRes.value.onchange = () => {
          emit({ camera: camRes.value.state as MediaPermissionState });
        };
      }
    }
    initializedWatchers = true;
  }

  emit({ mic, camera });
  return currentSnapshot;
}

/**
 * Eagerly requests Microphone (and optional Camera) permission without blocking on prior async queries
 * during a user gesture so the browser prompt appears instantaneously.
 * Always releases media tracks immediately after browser confirmation so hardware is free.
 */
export async function requestMediaPermissionsFast(options?: {
  audio?: boolean;
  video?: boolean;
  isUserGesture?: boolean;
}): Promise<MediaPermissionsSnapshot> {
  if (inFlightRequest) {
    return inFlightRequest;
  }

  const wantAudio = options?.audio !== false;
  const wantVideo = options?.video === true;
  const isGesture = options?.isUserGesture === true;

  const task = (async (): Promise<MediaPermissionsSnapshot> => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      emit({ mic: 'unavailable', camera: 'unavailable', autoAttempted: true });
      return currentSnapshot;
    }

    // Start permission status sync in background (never await before getUserMedia during a user gesture)
    const queryPromise = queryMediaPermissions();

    if (!isGesture) {
      const queried = await queryPromise;
      const needMic = wantAudio && queried.mic !== 'granted' && queried.mic !== 'unavailable';
      const needCam = wantVideo && queried.camera !== 'granted' && queried.camera !== 'unavailable';
      if (!needMic && !needCam) {
        emit({ autoAttempted: true });
        return currentSnapshot;
      }
    } else if (
      (!wantAudio || currentSnapshot.mic === 'granted' || currentSnapshot.mic === 'unavailable') &&
      (!wantVideo || currentSnapshot.camera === 'granted' || currentSnapshot.camera === 'unavailable')
    ) {
      emit({ autoAttempted: true });
      return currentSnapshot;
    }

    const probes: Promise<void>[] = [];

    if (
      wantAudio &&
      currentSnapshot.mic !== 'granted' &&
      currentSnapshot.mic !== 'unavailable'
    ) {
      // Invoke getUserMedia synchronously before any await so transient user activation is preserved
      probes.push(
        navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => {
            stopStream(stream);
            emit({ mic: 'granted' });
          })
          .catch((err) => {
            const state = classifyMediaError(err);
            if (!isGesture && state === 'denied') {
              void queryMediaPermissions();
            } else {
              emit({ mic: state });
            }
          }),
      );
    }

    if (
      wantVideo &&
      currentSnapshot.camera !== 'granted' &&
      currentSnapshot.camera !== 'unavailable'
    ) {
      probes.push(
        navigator.mediaDevices
          .getUserMedia({ video: true })
          .then((stream) => {
            stopStream(stream);
            emit({ camera: 'granted' });
          })
          .catch((err) => {
            const state = classifyMediaError(err);
            if (!isGesture && state === 'denied') {
              void queryMediaPermissions();
            } else {
              emit({ camera: state });
            }
          }),
      );
    }

    await Promise.allSettled([...probes, queryPromise]);
    emit({ autoAttempted: true });
    return currentSnapshot;
  })();

  inFlightRequest = task;
  try {
    return await task;
  } finally {
    inFlightRequest = null;
  }
}
