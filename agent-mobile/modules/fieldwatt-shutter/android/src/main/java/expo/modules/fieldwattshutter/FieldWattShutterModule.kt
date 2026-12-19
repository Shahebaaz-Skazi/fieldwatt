package expo.modules.fieldwattshutter

import android.app.Activity
import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log
import android.view.KeyEvent
import android.widget.EditText
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference

object FieldWattShutterBridge {
  private const val TAG = "FieldWattShutter"

  @Volatile
  var enabled: Boolean = false
    private set

  private val activeModuleRef = AtomicReference<WeakReference<FieldWattShutterModule>?>(null)
  private val pressedShutterKeys = ConcurrentHashMap.newKeySet<Int>()

  private fun isDebuggable(context: Context?): Boolean {
    return ((context?.applicationInfo?.flags ?: 0) and ApplicationInfo.FLAG_DEBUGGABLE) != 0
  }

  private fun isSupportedShutterKey(keyCode: Int): Boolean {
    return when (keyCode) {
      KeyEvent.KEYCODE_VOLUME_UP,
      KeyEvent.KEYCODE_VOLUME_DOWN,
      KeyEvent.KEYCODE_CAMERA,
      KeyEvent.KEYCODE_ENTER,
      KeyEvent.KEYCODE_NUMPAD_ENTER -> true
      else -> false
    }
  }

  fun registerModule(module: FieldWattShutterModule) {
    activeModuleRef.set(WeakReference(module))
  }

  fun setShutterEnabled(module: FieldWattShutterModule, isEnabled: Boolean, context: Context?) {
    if (isEnabled) {
      activeModuleRef.set(WeakReference(module))
    }
    enabled = isEnabled
    if (isDebuggable(context)) {
      Log.d(TAG, "setShutterEnabled=$isEnabled")
    }
  }

  fun resetState(context: Context? = null) {
    val wasEnabled = enabled
    enabled = false
    pressedShutterKeys.clear()
    if (wasEnabled && isDebuggable(context)) {
      Log.d(TAG, "resetState -> shutter disabled")
    }
  }

  fun clearModule(module: FieldWattShutterModule) {
    val current = activeModuleRef.get()?.get()
    if (current == null || current === module) {
      activeModuleRef.set(null)
      resetState()
    }
  }

  fun handleKeyEvent(activity: Activity, event: KeyEvent): Boolean {
    val keyCode = event.keyCode
    if (!isSupportedShutterKey(keyCode)) {
      return false
    }

    // Never hijack Enter keys while the user is typing in a text input.
    if ((keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER) &&
      activity.currentFocus is EditText
    ) {
      return false
    }

    if (event.action == KeyEvent.ACTION_DOWN) {
      if (!enabled) {
        return false
      }

      if (event.repeatCount == 0) {
        val isInitialPress = pressedShutterKeys.add(keyCode)
        if (isInitialPress) {
          val module = activeModuleRef.get()?.get()
          if (module != null) {
            if (isDebuggable(activity)) {
              Log.d(TAG, "Dispatching shutter event keyCode=$keyCode deviceId=${event.deviceId}")
            }
            module.emitHardwareShutter(keyCode, event.eventTime, event.deviceId)
          }
        }
      }
      // Consume initial press and held repeats so Android does not change device volume.
      return true
    }

    if (event.action == KeyEvent.ACTION_UP) {
      val wasPressedWhileEnabled = pressedShutterKeys.remove(keyCode)
      if (wasPressedWhileEnabled || enabled) {
        if (isDebuggable(activity)) {
          Log.d(TAG, "Consumed ACTION_UP keyCode=$keyCode")
        }
        return true
      }
      return false
    }

    return false
  }
}

class FieldWattShutterModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FieldWattShutter")

    Events("onHardwareShutter")

    Function("setShutterEnabled") { isEnabled: Boolean ->
      FieldWattShutterBridge.setShutterEnabled(
        this@FieldWattShutterModule,
        isEnabled,
        appContext.reactContext
      )
    }

    OnCreate {
      FieldWattShutterBridge.registerModule(this@FieldWattShutterModule)
    }

    OnActivityEntersBackground {
      FieldWattShutterBridge.resetState(appContext.reactContext)
    }

    OnActivityDestroys {
      FieldWattShutterBridge.clearModule(this@FieldWattShutterModule)
    }

    OnDestroy {
      FieldWattShutterBridge.clearModule(this@FieldWattShutterModule)
    }
  }

  internal fun emitHardwareShutter(keyCode: Int, eventTime: Long, deviceId: Int) {
    sendEvent(
      "onHardwareShutter",
      mapOf(
        "keyCode" to keyCode,
        "eventTime" to eventTime.toDouble(),
        "deviceId" to deviceId
      )
    )
  }
}
