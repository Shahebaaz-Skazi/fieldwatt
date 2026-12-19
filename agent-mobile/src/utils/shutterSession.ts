import type { HardwareShutterEvent } from '../../modules/fieldwatt-shutter/src';

export const SHUTTER_TRACE_TAG = '[FIELDWATT_SHUTTER_TRACE]';

export type ShutterAdapter = {
  isAvailable: () => boolean;
  addListener: (listener: (event: HardwareShutterEvent) => void) => { remove: () => void };
  activate: (sessionId: string) => boolean;
  deactivate: (sessionId: string) => void;
};

export type CaptureGuardSnapshot = {
  isCapturing: boolean;
  hasCameraRef: boolean;
  cameraActive: boolean;
  activeSessionId: string | null;
  readySessionId: string | null;
  permissionGranted: boolean;
  screenFocused: boolean;
  appState: string;
  hasPhotoUri: boolean;
  hasPendingWatermark: boolean;
  watermarking: boolean;
  submitting: boolean;
  eventSessionId?: string | null;
};

export type CaptureGuardResult =
  | { allowed: true }
  | { allowed: false; reason: string };

export function evaluateCaptureGuard(snap: CaptureGuardSnapshot): CaptureGuardResult {
  if (snap.isCapturing) return { allowed: false, reason: 'capture_already_in_progress' };
  if (!snap.hasCameraRef) return { allowed: false, reason: 'missing_camera_ref' };
  if (!snap.cameraActive) return { allowed: false, reason: 'camera_not_visible' };
  if (!snap.activeSessionId || snap.readySessionId !== snap.activeSessionId) {
    return { allowed: false, reason: 'camera_not_ready_for_session' };
  }
  if (snap.eventSessionId != null && snap.eventSessionId !== snap.activeSessionId) {
    return { allowed: false, reason: 'stale_session_event' };
  }
  if (!snap.permissionGranted) return { allowed: false, reason: 'permission_denied' };
  if (!snap.screenFocused) return { allowed: false, reason: 'screen_not_focused' };
  if (snap.appState !== 'active') return { allowed: false, reason: 'app_not_foreground' };
  if (snap.hasPhotoUri) return { allowed: false, reason: 'preview_active' };
  if (snap.hasPendingWatermark) return { allowed: false, reason: 'watermark_pending' };
  if (snap.watermarking) return { allowed: false, reason: 'watermarking_in_progress' };
  if (snap.submitting) return { allowed: false, reason: 'submitting_in_progress' };
  return { allowed: true };
}

export type MountShutterSessionOptions = {
  sessionId: string;
  adapter: ShutterAdapter;
  isSessionCurrent: (sessionId: string) => boolean;
  onShutter: (event: HardwareShutterEvent) => void;
  onReleaseSession?: (sessionId: string) => void;
  log?: (msg: string) => void;
};

/**
 * Enforces strict ordering:
 * 1. Verify availability & active session.
 * 2. Register JS listener first.
 * 3. Re-verify active session & activate native bridge.
 * Cleanup reverses strictly: deactivate(sessionId) -> remove() -> release.
 */
export function mountHardwareShutterSession(options: MountShutterSessionOptions): {
  armed: boolean;
  cleanup: () => void;
} {
  const {
    sessionId,
    adapter,
    isSessionCurrent,
    onShutter,
    onReleaseSession,
    log = (msg: string) => console.log(SHUTTER_TRACE_TAG, msg),
  } = options;

  if (!adapter.isAvailable()) {
    log(`js_shutter_skip reason=native_module_unavailable session=${sessionId}`);
    return { armed: false, cleanup: () => {} };
  }

  if (!isSessionCurrent(sessionId)) {
    log(`js_shutter_skip reason=session_not_current session=${sessionId}`);
    return { armed: false, cleanup: () => {} };
  }

  let cleanedUp = false;

  // Step 1: Register JS listener BEFORE enabling native interception.
  const subscription = adapter.addListener((event) => {
    log(
      `js_event_received code=${event.keyCode} down=${event.downTime} dev=${event.deviceId} evSession=${event.sessionId} curSession=${sessionId}`
    );
    if (cleanedUp || event.sessionId !== sessionId || !isSessionCurrent(sessionId)) {
      log(
        `js_event_rejected reason=stale_session cleanedUp=${cleanedUp} evSession=${event.sessionId} owned=${sessionId}`
      );
      return;
    }
    onShutter(event);
  });
  log(`js_listener_registered session=${sessionId}`);

  // Step 2: Re-verify module availability & active session before enabling native interception.
  if (!adapter.isAvailable() || !isSessionCurrent(sessionId)) {
    log(`js_shutter_abort_before_activate session=${sessionId}`);
    subscription.remove();
    return { armed: false, cleanup: () => {} };
  }

  // Step 3: Enable native interception for this session owner token.
  const effective = adapter.activate(sessionId);
  log(`js_shutter_activated session=${sessionId} nativeEff=${effective}`);

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    // Cleanup 1: Disable interception for owned session first.
    adapter.deactivate(sessionId);
    // Cleanup 2: Remove JS listener.
    subscription.remove();
    // Cleanup 3: Notify session release.
    onReleaseSession?.(sessionId);
    log(`js_shutter_cleanup session=${sessionId}`);
  };

  return { armed: true, cleanup };
}
