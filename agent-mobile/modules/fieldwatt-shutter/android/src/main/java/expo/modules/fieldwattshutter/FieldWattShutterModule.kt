package expo.modules.fieldwattshutter

import android.app.Activity
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import android.widget.EditText
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicReference

object FieldWattShutterBridge {
  private const val TAG = "FIELDWATT_SHUTTER_TRACE"

  private val state = FieldWattShutterState()
  private val activeModuleRef = AtomicReference<WeakReference<FieldWattShutterModule>?>(null)

  private fun currentModuleOrNull(): FieldWattShutterModule? {
    return activeModuleRef.get()?.get()
  }

  fun onModuleCreated(module: FieldWattShutterModule, activity: Activity?) {
    activeModuleRef.set(WeakReference(module))
    val foreground = activity != null && !activity.isFinishing && !activity.isDestroyed
    val focus = activity?.hasWindowFocus() ?: false
    state.onModuleCreated(foreground, focus)
    val snap = state.getSnapshot()
    Log.i(
      TAG,
      "native_module_created fg=${snap.isActivityForeground} focus=${snap.hasWindowFocus} req=${snap.jsRequested} session=${snap.activeSessionId}"
    )
  }

  fun activateSession(
    module: FieldWattShutterModule,
    sessionId: String,
    activity: Activity?
  ): Boolean {
    activeModuleRef.set(WeakReference(module))
    val foreground = activity != null && !activity.isFinishing && !activity.isDestroyed
    val focus = activity?.hasWindowFocus() ?: false
    val snap = state.activateSession(sessionId, true, foreground, focus)
    val effective = snap.isEffectivelyEnabled(true)
    Log.i(
      TAG,
      "native_activate session=$sessionId req=${snap.jsRequested} fg=${snap.isActivityForeground} focus=${snap.hasWindowFocus} eff=$effective"
    )
    return effective
  }

  fun deactivateSession(sessionId: String) {
    val deactivated = state.deactivateSession(sessionId)
    val snap = state.getSnapshot()
    Log.i(
      TAG,
      "native_deactivate session=$sessionId applied=$deactivated activeSession=${snap.activeSessionId} req=${snap.jsRequested} eff=${snap.isEffectivelyEnabled(currentModuleOrNull() != null)}"
    )
  }

  fun onActivityForeground(activity: Activity?) {
    val focus = activity?.hasWindowFocus() ?: false
    val snap = state.onActivityForeground(focus)
    Log.i(
      TAG,
      "native_fg focus=${snap.hasWindowFocus} req=${snap.jsRequested} session=${snap.activeSessionId} eff=${snap.isEffectivelyEnabled(currentModuleOrNull() != null)}"
    )
  }

  fun onActivityBackground() {
    val snap = state.onActivityBackground()
    Log.i(
      TAG,
      "native_bg req=${snap.jsRequested} session=${snap.activeSessionId} eff=false tracked=${snap.trackedPressCount}"
    )
  }

  fun onWindowFocusChanged(activity: Activity?, hasFocus: Boolean) {
    val snap = state.onWindowFocusChanged(hasFocus)
    Log.i(
      TAG,
      "native_window_focus hasFocus=$hasFocus fg=${snap.isActivityForeground} req=${snap.jsRequested} session=${snap.activeSessionId} eff=${snap.isEffectivelyEnabled(currentModuleOrNull() != null)}"
    )
  }

  fun onActivityDestroyed(activity: Activity?) {
    val snap = state.onActivityDestroyed()
    Log.i(
      TAG,
      "native_activity_destroyed finishing=${activity?.isFinishing} req=${snap.jsRequested} session=${snap.activeSessionId} eff=false"
    )
  }

  fun onModuleDestroyed(module: FieldWattShutterModule) {
    val current = activeModuleRef.get()?.get()
    if (current == null || current === module) {
      activeModuleRef.compareAndSet(activeModuleRef.get(), null)
      val snap = state.onModuleDestroyed()
      Log.i(TAG, "native_module_destroyed req=${snap.jsRequested} session=${snap.activeSessionId}")
    } else {
      Log.i(TAG, "native_module_destroyed_stale_skipped")
    }
  }

  fun handleKeyEvent(activity: Activity, event: KeyEvent): Boolean {
    val module = currentModuleOrNull()
    val moduleReady = module != null
    val isEditText = activity.currentFocus is EditText
    val nowMs = SystemClock.uptimeMillis()

    val decision = state.handleKeyEvent(
      event.action,
      event.keyCode,
      event.repeatCount,
      event.downTime,
      event.deviceId,
      nowMs,
      isEditText,
      moduleReady
    )

    if (FieldWattShutterState.isSupportedShutterKey(event.keyCode)) {
      Log.i(
        TAG,
        "native_key t=$nowMs action=${event.action} code=${event.keyCode} rep=${event.repeatCount} down=${event.downTime} dev=${event.deviceId} req=${decision.requestedEnabled} eff=${decision.effectiveEnabled} focus=${activity.hasWindowFocus()} consumed=${decision.consumed} emit=${decision.emit} reason=${decision.reason} session=${decision.sessionId} tracked=${decision.trackedPressCount}"
      )
    }

    if (decision.emit && module != null && decision.sessionId != null) {
      module.emitHardwareShutter(
        event.keyCode,
        event.eventTime,
        event.deviceId,
        event.downTime,
        decision.sessionId
      )
    }

    return decision.consumed
  }
}

class FieldWattShutterModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FieldWattShutter")

    Events("onHardwareShutter")

    Function("activateShutter") { sessionId: String ->
      FieldWattShutterBridge.activateSession(
        this@FieldWattShutterModule,
        sessionId,
        appContext.currentActivity
      )
    }

    Function("deactivateShutter") { sessionId: String ->
      FieldWattShutterBridge.deactivateSession(sessionId)
    }

    OnCreate {
      FieldWattShutterBridge.onModuleCreated(this@FieldWattShutterModule, appContext.currentActivity)
    }

    OnActivityEntersForeground {
      FieldWattShutterBridge.onActivityForeground(appContext.currentActivity)
    }

    OnActivityEntersBackground {
      FieldWattShutterBridge.onActivityBackground()
    }

    OnActivityDestroys {
      FieldWattShutterBridge.onActivityDestroyed(appContext.currentActivity)
    }

    OnDestroy {
      FieldWattShutterBridge.onModuleDestroyed(this@FieldWattShutterModule)
    }
  }

  internal fun emitHardwareShutter(
    keyCode: Int,
    eventTime: Long,
    deviceId: Int,
    downTime: Long,
    sessionId: String
  ) {
    try {
      sendEvent(
        "onHardwareShutter",
        mapOf(
          "keyCode" to keyCode,
          "eventTime" to eventTime.toDouble(),
          "deviceId" to deviceId,
          "downTime" to downTime.toDouble(),
          "sessionId" to sessionId
        )
      )
      Log.i(
        "FIELDWATT_SHUTTER_TRACE",
        "native_emit_ok code=$keyCode down=$downTime dev=$deviceId session=$sessionId"
      )
    } catch (t: Throwable) {
      Log.e(
        "FIELDWATT_SHUTTER_TRACE",
        "native_emit_failed code=$keyCode down=$downTime dev=$deviceId session=$sessionId err=${t.message}"
      )
    }
  }
}
