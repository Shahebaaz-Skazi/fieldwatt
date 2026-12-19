package expo.modules.fieldwattshutter;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

/**
 * Thread-safe press-identity and lifecycle state machine for FieldWattShutter.
 * Pure Java with zero Android framework dependencies so JVM unit tests verify
 * the exact production native transition rules directly.
 */
public final class FieldWattShutterState {
  public static final int ACTION_DOWN = 0;
  public static final int ACTION_UP = 1;

  public static final int KEYCODE_VOLUME_UP = 24;
  public static final int KEYCODE_VOLUME_DOWN = 25;
  public static final int KEYCODE_CAMERA = 27;
  public static final int KEYCODE_ENTER = 66;
  public static final int KEYCODE_NUMPAD_ENTER = 160;

  static final long STALE_PRESS_TTL_MS = 30_000L;
  static final int MAX_TRACKED_PRESSES = 32;

  public static final class PressKey {
    public final int deviceId;
    public final int keyCode;

    public PressKey(int deviceId, int keyCode) {
      this.deviceId = deviceId;
      this.keyCode = keyCode;
    }

    @Override
    public boolean equals(Object o) {
      if (this == o) return true;
      if (!(o instanceof PressKey)) return false;
      PressKey other = (PressKey) o;
      return deviceId == other.deviceId && keyCode == other.keyCode;
    }

    @Override
    public int hashCode() {
      return Objects.hash(deviceId, keyCode);
    }
  }

  public static final class ConsumedPress {
    public final long downTime;
    public final long recordedAtMs;

    public ConsumedPress(long downTime, long recordedAtMs) {
      this.downTime = downTime;
      this.recordedAtMs = recordedAtMs;
    }
  }

  public static final class KeyDecision {
    public final boolean consumed;
    public final boolean emit;
    public final String sessionId;
    public final String reason;
    public final boolean requestedEnabled;
    public final boolean effectiveEnabled;
    public final int trackedPressCount;

    public KeyDecision(
        boolean consumed,
        boolean emit,
        String sessionId,
        String reason,
        boolean requestedEnabled,
        boolean effectiveEnabled,
        int trackedPressCount) {
      this.consumed = consumed;
      this.emit = emit;
      this.sessionId = sessionId;
      this.reason = reason;
      this.requestedEnabled = requestedEnabled;
      this.effectiveEnabled = effectiveEnabled;
      this.trackedPressCount = trackedPressCount;
    }
  }

  public static final class LifecycleSnapshot {
    public final boolean jsRequested;
    public final String activeSessionId;
    public final boolean isActivityForeground;
    public final boolean hasWindowFocus;
    public final int trackedPressCount;

    public LifecycleSnapshot(
        boolean jsRequested,
        String activeSessionId,
        boolean isActivityForeground,
        boolean hasWindowFocus,
        int trackedPressCount) {
      this.jsRequested = jsRequested;
      this.activeSessionId = activeSessionId;
      this.isActivityForeground = isActivityForeground;
      this.hasWindowFocus = hasWindowFocus;
      this.trackedPressCount = trackedPressCount;
    }

    public boolean isEffectivelyEnabled(boolean moduleReady) {
      return jsRequested
          && activeSessionId != null
          && !activeSessionId.isEmpty()
          && isActivityForeground
          && hasWindowFocus
          && moduleReady;
    }
  }

  private final Object lock = new Object();
  private final LinkedHashMap<PressKey, ConsumedPress> consumedPresses = new LinkedHashMap<>();

  private boolean jsRequested = false;
  private String activeSessionId = null;
  private boolean isActivityForeground = false;
  private boolean hasWindowFocus = false;

  public static boolean isSupportedShutterKey(int keyCode) {
    return keyCode == KEYCODE_VOLUME_UP
        || keyCode == KEYCODE_VOLUME_DOWN
        || keyCode == KEYCODE_CAMERA
        || keyCode == KEYCODE_ENTER
        || keyCode == KEYCODE_NUMPAD_ENTER;
  }

  public LifecycleSnapshot getSnapshot() {
    synchronized (lock) {
      return snapshotLocked();
    }
  }

  public boolean isEffectivelyEnabled(boolean moduleReady) {
    synchronized (lock) {
      return isEffectivelyEnabledLocked(moduleReady);
    }
  }

  public void onModuleCreated(boolean activityForeground, boolean windowFocus) {
    synchronized (lock) {
      this.isActivityForeground = activityForeground;
      this.hasWindowFocus = windowFocus;
    }
  }

  public LifecycleSnapshot activateSession(
      String sessionId, boolean moduleReady, boolean activityForeground, boolean windowFocus) {
    synchronized (lock) {
      if (!moduleReady || sessionId == null || sessionId.isEmpty()) {
        return snapshotLocked();
      }
      this.jsRequested = true;
      this.activeSessionId = sessionId;
      if (activityForeground) {
        this.isActivityForeground = true;
      }
      if (windowFocus) {
        this.hasWindowFocus = true;
      }
      return snapshotLocked();
    }
  }

  public boolean deactivateSession(String sessionId) {
    synchronized (lock) {
      if (sessionId == null || !sessionId.equals(this.activeSessionId)) {
        return false;
      }
      this.jsRequested = false;
      this.activeSessionId = null;
      return true;
    }
  }

  public LifecycleSnapshot onActivityForeground(boolean windowFocus) {
    synchronized (lock) {
      this.isActivityForeground = true;
      if (windowFocus) {
        this.hasWindowFocus = true;
      }
      return snapshotLocked();
    }
  }

  public LifecycleSnapshot onActivityBackground() {
    synchronized (lock) {
      this.isActivityForeground = false;
      this.consumedPresses.clear();
      return snapshotLocked();
    }
  }

  public LifecycleSnapshot onWindowFocusChanged(boolean hasFocus) {
    synchronized (lock) {
      this.hasWindowFocus = hasFocus;
      if (!hasFocus) {
        this.consumedPresses.clear();
      }
      return snapshotLocked();
    }
  }

  public LifecycleSnapshot onActivityDestroyed() {
    synchronized (lock) {
      this.isActivityForeground = false;
      this.hasWindowFocus = false;
      this.consumedPresses.clear();
      return snapshotLocked();
    }
  }

  public LifecycleSnapshot onModuleDestroyed() {
    synchronized (lock) {
      this.jsRequested = false;
      this.activeSessionId = null;
      this.isActivityForeground = false;
      this.hasWindowFocus = false;
      this.consumedPresses.clear();
      return snapshotLocked();
    }
  }

  public KeyDecision handleKeyEvent(
      int action,
      int keyCode,
      int repeatCount,
      long downTime,
      int deviceId,
      long nowMs,
      boolean isTextInputFocused,
      boolean moduleReady) {
    synchronized (lock) {
      pruneStalePressesLocked(nowMs);
      boolean effective = isEffectivelyEnabledLocked(moduleReady);

      if (!isSupportedShutterKey(keyCode)) {
        return decisionLocked(false, false, null, "unsupported_key", effective);
      }

      if ((keyCode == KEYCODE_ENTER || keyCode == KEYCODE_NUMPAD_ENTER) && isTextInputFocused) {
        return decisionLocked(false, false, null, "edit_text_focused", effective);
      }

      PressKey pressKey = new PressKey(deviceId, keyCode);

      if (action == ACTION_DOWN) {
        ConsumedPress existing = consumedPresses.get(pressKey);
        if (existing != null && existing.downTime == downTime) {
          // Repeat or bounce of the exact same physical press: refresh timestamp and consume without re-emitting.
          consumedPresses.remove(pressKey);
          consumedPresses.put(pressKey, new ConsumedPress(downTime, nowMs));
          String reason = repeatCount > 0 ? "held_repeat_consumed" : "duplicate_down_same_downtime";
          return decisionLocked(true, false, null, reason, effective);
        }

        if (repeatCount > 0) {
          // Hold repeat from a press that was NOT captured on initial down: forward normally.
          return decisionLocked(false, false, null, "unowned_repeat_forwarded", effective);
        }

        if (!effective) {
          return decisionLocked(false, false, null, disabledReasonLocked(moduleReady), false);
        }

        // Initial ACTION_DOWN with a new (deviceId, keyCode, downTime) press identity.
        // Replaces any previous unreleased entry if an earlier ACTION_UP was dropped.
        consumedPresses.remove(pressKey);
        consumedPresses.put(pressKey, new ConsumedPress(downTime, nowMs));
        evictOverflowLocked();
        String session = activeSessionId;
        return decisionLocked(true, true, session, "emit_shutter", true);
      }

      if (action == ACTION_UP) {
        ConsumedPress tracked = consumedPresses.get(pressKey);
        if (tracked != null && (tracked.downTime == downTime || downTime <= 0L)) {
          consumedPresses.remove(pressKey);
          return decisionLocked(true, false, null, "consumed_press_up", effective);
        }
        return decisionLocked(false, false, null, "unconsumed_press_up", effective);
      }

      return decisionLocked(false, false, null, "ignored_action", effective);
    }
  }

  private void pruneStalePressesLocked(long nowMs) {
    Iterator<Map.Entry<PressKey, ConsumedPress>> it = consumedPresses.entrySet().iterator();
    while (it.hasNext()) {
      Map.Entry<PressKey, ConsumedPress> entry = it.next();
      if ((nowMs - entry.getValue().recordedAtMs) > STALE_PRESS_TTL_MS) {
        it.remove();
      }
    }
  }

  private void evictOverflowLocked() {
    while (consumedPresses.size() > MAX_TRACKED_PRESSES) {
      Iterator<PressKey> it = consumedPresses.keySet().iterator();
      if (!it.hasNext()) break;
      it.next();
      it.remove();
    }
  }

  private boolean isEffectivelyEnabledLocked(boolean moduleReady) {
    return jsRequested
        && activeSessionId != null
        && !activeSessionId.isEmpty()
        && isActivityForeground
        && hasWindowFocus
        && moduleReady;
  }

  private String disabledReasonLocked(boolean moduleReady) {
    if (!moduleReady) return "module_unavailable";
    if (!jsRequested || activeSessionId == null || activeSessionId.isEmpty()) return "js_disabled";
    if (!isActivityForeground) return "activity_not_foreground";
    if (!hasWindowFocus) return "window_not_focused";
    return "disabled";
  }

  private LifecycleSnapshot snapshotLocked() {
    return new LifecycleSnapshot(
        jsRequested, activeSessionId, isActivityForeground, hasWindowFocus, consumedPresses.size());
  }

  private KeyDecision decisionLocked(
      boolean consumed, boolean emit, String sessionId, String reason, boolean effective) {
    return new KeyDecision(
        consumed, emit, sessionId, reason, jsRequested, effective, consumedPresses.size());
  }
}
