import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const compiledUrl = pathToFileURL(
  path.resolve('f:/fieldwatt/agent-mobile/.tmp-test/src/utils/shutterSession.js')
).href;

const { evaluateCaptureGuard, mountHardwareShutterSession } = await import(compiledUrl);

function makeGuardSnap(overrides = {}) {
  return {
    isCapturing: false,
    hasCameraRef: true,
    cameraActive: true,
    activeSessionId: 'cam_1',
    readySessionId: 'cam_1',
    permissionGranted: true,
    screenFocused: true,
    appState: 'active',
    hasPhotoUri: false,
    hasPendingWatermark: false,
    watermarking: false,
    submitting: false,
    ...overrides,
  };
}

test('Registration and cleanup order: subscribe -> verify -> activate / deactivate -> remove -> release', () => {
  const ops = [];
  let listenerRef = null;
  let currentSession = 'cam_1';

  const adapter = {
    isAvailable: () => {
      ops.push('isAvailable');
      return true;
    },
    addListener: (fn) => {
      ops.push('addListener');
      listenerRef = fn;
      return {
        remove: () => {
          ops.push('removeListener');
          listenerRef = null;
        },
      };
    },
    activate: (sid) => {
      ops.push(`activate:${sid}`);
      assert.ok(listenerRef !== null, 'listener must exist BEFORE native activation');
      return true;
    },
    deactivate: (sid) => {
      ops.push(`deactivate:${sid}`);
      assert.ok(listenerRef !== null, 'deactivate must happen BEFORE removing listener');
    },
  };

  const mounted = mountHardwareShutterSession({
    sessionId: 'cam_1',
    adapter,
    isSessionCurrent: (sid) => sid === currentSession,
    onShutter: () => ops.push('onShutter'),
    onReleaseSession: (sid) => ops.push(`release:${sid}`),
    log: () => {},
  });

  assert.equal(mounted.armed, true);
  assert.deepEqual(ops, ['isAvailable', 'addListener', 'isAvailable', 'activate:cam_1']);

  mounted.cleanup();
  assert.deepEqual(ops, [
    'isAvailable',
    'addListener',
    'isAvailable',
    'activate:cam_1',
    'deactivate:cam_1',
    'removeListener',
    'release:cam_1',
  ]);
});

test('Test 8: Native module unavailable gracefully skips registration without throwing', () => {
  let called = false;
  const adapter = {
    isAvailable: () => false,
    addListener: () => {
      called = true;
      return { remove: () => {} };
    },
    activate: () => {
      called = true;
      return false;
    },
    deactivate: () => {
      called = true;
    },
  };

  const mounted = mountHardwareShutterSession({
    sessionId: 'cam_1',
    adapter,
    isSessionCurrent: () => true,
    onShutter: () => {
      called = true;
    },
    log: () => {},
  });

  assert.equal(mounted.armed, false);
  mounted.cleanup();
  assert.equal(called, false);
});

test('Test 9: Old camera session cleanup after new session activates does not kill new session', () => {
  let activeOwner = null;
  let currentSession = 'cam_1';
  const listeners = new Map();

  const adapter = {
    isAvailable: () => true,
    addListener: (fn) => {
      const id = listeners.size + 1;
      listeners.set(id, fn);
      return { remove: () => listeners.delete(id) };
    },
    activate: (sid) => {
      activeOwner = sid;
      return true;
    },
    deactivate: (sid) => {
      if (activeOwner === sid) activeOwner = null;
    },
  };

  const first = mountHardwareShutterSession({
    sessionId: 'cam_1',
    adapter,
    isSessionCurrent: (sid) => sid === currentSession,
    onShutter: () => {},
    log: () => {},
  });

  // New screen session activates before old screen cleanup runs
  currentSession = 'cam_2';
  const second = mountHardwareShutterSession({
    sessionId: 'cam_2',
    adapter,
    isSessionCurrent: (sid) => sid === currentSession,
    onShutter: () => {},
    log: () => {},
  });

  assert.equal(activeOwner, 'cam_2');
  first.cleanup();
  assert.equal(activeOwner, 'cam_2', 'cleaning up cam_1 must leave cam_2 active');
  second.cleanup();
  assert.equal(activeOwner, null);
});

test('Test 10: Stale native event delivered after camera closure or session change is rejected', () => {
  let currentSession = 'cam_1';
  let deliveredCount = 0;
  let registeredListener = null;

  const adapter = {
    isAvailable: () => true,
    addListener: (fn) => {
      registeredListener = fn;
      return { remove: () => {} };
    },
    activate: () => true,
    deactivate: () => {},
  };

  const mounted = mountHardwareShutterSession({
    sessionId: 'cam_1',
    adapter,
    isSessionCurrent: (sid) => sid === currentSession,
    onShutter: () => {
      deliveredCount++;
    },
    log: () => {},
  });

  // Event carrying wrong/old sessionId while cam_1 is open
  registeredListener({ keyCode: 24, eventTime: 1, deviceId: 1, downTime: 1, sessionId: 'cam_0' });
  assert.equal(deliveredCount, 0);

  // Camera closes before a native event finishes crossing bridge
  currentSession = null;
  mounted.cleanup();
  registeredListener({ keyCode: 24, eventTime: 2, deviceId: 1, downTime: 2, sessionId: 'cam_1' });
  assert.equal(deliveredCount, 0);

  const guardResult = evaluateCaptureGuard(
    makeGuardSnap({ activeSessionId: 'cam_2', readySessionId: 'cam_2', eventSessionId: 'cam_1' })
  );
  assert.deepEqual(guardResult, { allowed: false, reason: 'stale_session_event' });
});

test('Test 11: Simultaneous hardware and screen shutter presses allow only one capture', async () => {
  let isCapturing = false;
  let cameraActive = true;
  let captureCalls = 0;
  const rejected = [];

  async function simulatedHandleCapture(source, eventSessionId) {
    const guard = evaluateCaptureGuard(
      makeGuardSnap({
        isCapturing,
        cameraActive,
        eventSessionId: source === 'hardware' ? eventSessionId : undefined,
      })
    );
    if (!guard.allowed) {
      rejected.push(guard.reason);
      return;
    }
    isCapturing = true;
    captureCalls++;
    try {
      await new Promise((r) => setTimeout(r, 20));
      cameraActive = false;
    } finally {
      isCapturing = false;
    }
  }

  await Promise.all([
    simulatedHandleCapture('hardware', 'cam_1'),
    simulatedHandleCapture('screen'),
  ]);

  assert.equal(captureCalls, 1);
  assert.deepEqual(rejected, ['capture_already_in_progress']);
});

test('Test 12: Capture failure releases lock and permits subsequent valid capture', async () => {
  let isCapturing = false;
  let cameraActive = true;
  let attempt = 0;

  async function simulatedHandleCapture() {
    const guard = evaluateCaptureGuard(makeGuardSnap({ isCapturing, cameraActive }));
    if (!guard.allowed) return false;
    isCapturing = true;
    attempt++;
    try {
      if (attempt === 1) {
        throw new Error('Camera busy');
      }
      cameraActive = false;
      return true;
    } catch {
      return false;
    } finally {
      isCapturing = false;
    }
  }

  const firstOk = await simulatedHandleCapture();
  assert.equal(firstOk, false);
  assert.equal(isCapturing, false, 'capture lock must reset on failure');

  const secondOk = await simulatedHandleCapture();
  assert.equal(secondOk, true);
  assert.equal(cameraActive, false);
});
