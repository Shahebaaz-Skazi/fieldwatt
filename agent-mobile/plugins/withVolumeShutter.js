const {
  withMainActivity,
  withMainApplication,
  withDangerousMod,
} = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Ponytail: Expo config plugin to bridge Android hardware shutter / volume keys
 * (Bluetooth selfie sticks, volume up/down, enter, camera key) to React Native JS
 * ONLY while the in-app camera is active.
 */
function withVolumeShutter(config) {
  const androidPackage = config.android?.package || 'com.fieldeatt.agent';
  const packagePath = androidPackage.split('.');

  // 1. Write HardwareShutterModule.kt and HardwareShutterPackage.kt
  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const targetDir = path.join(
        mod.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        ...packagePath
      );
      fs.mkdirSync(targetDir, { recursive: true });

      const moduleKt = `package ${androidPackage}

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class HardwareShutterModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  override fun initialize() {
    super.initialize()
    activeContext = reactApplicationContext
  }

  override fun invalidate() {
    super.invalidate()
    if (activeContext === reactApplicationContext) {
      activeContext = null
    }
    enabled = false
  }

  @ReactMethod
  fun setEnabled(isEnabled: Boolean) {
    activeContext = reactApplicationContext
    enabled = isEnabled
  }

  companion object {
    const val NAME = "HardwareShutter"

    @Volatile
    var enabled: Boolean = false

    @Volatile
    var activeContext: ReactApplicationContext? = null

    fun emitShutter(keyCode: Int) {
      try {
        activeContext?.emitDeviceEvent("onHardwareShutter", keyCode)
      } catch (_: Throwable) {
      }
    }
  }
}
`;

      const packageKt = `package ${androidPackage}

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class HardwareShutterPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return if (name == HardwareShutterModule.NAME) {
      HardwareShutterModule(reactContext)
    } else {
      null
    }
  }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
    return ReactModuleInfoProvider {
      mapOf(
        HardwareShutterModule.NAME to ReactModuleInfo(
          HardwareShutterModule.NAME,
          HardwareShutterModule::class.java.name,
          false,
          false,
          false,
          false
        )
      )
    }
  }
}
`;

      fs.writeFileSync(path.join(targetDir, 'HardwareShutterModule.kt'), moduleKt, 'utf8');
      fs.writeFileSync(path.join(targetDir, 'HardwareShutterPackage.kt'), packageKt, 'utf8');
      return mod;
    },
  ]);

  // 2. Register HardwareShutterPackage in MainApplication.kt
  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    if (!contents.includes('HardwareShutterPackage()')) {
      if (contents.includes('// add(MyReactNativePackage())')) {
        contents = contents.replace(
          '// add(MyReactNativePackage())',
          '// add(MyReactNativePackage())\n          add(HardwareShutterPackage())'
        );
      } else if (contents.includes('PackageList(this).packages.apply {')) {
        contents = contents.replace(
          'PackageList(this).packages.apply {',
          'PackageList(this).packages.apply {\n          add(HardwareShutterPackage())'
        );
      } else {
        throw new Error('withVolumeShutter: Could not find packageList anchor in MainApplication.kt');
      }
      mod.modResults.contents = contents;
    }
    return mod;
  });

  // 3. Intercept shutter / volume keys in MainActivity.kt when enabled
  config = withMainActivity(config, (mod) => {
    let contents = mod.modResults.contents;

    if (!contents.includes('import android.view.KeyEvent')) {
      contents = contents.replace(
        'import android.os.Bundle',
        'import android.os.Bundle\nimport android.view.KeyEvent'
      );
    }

    if (!contents.includes('HardwareShutterModule.enabled')) {
      const dispatchBlock = `
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val isShutterKey = when (event.keyCode) {
      KeyEvent.KEYCODE_VOLUME_UP,
      KeyEvent.KEYCODE_VOLUME_DOWN,
      KeyEvent.KEYCODE_CAMERA,
      KeyEvent.KEYCODE_ENTER,
      KeyEvent.KEYCODE_NUMPAD_ENTER,
      KeyEvent.KEYCODE_DPAD_CENTER,
      KeyEvent.KEYCODE_SPACE,
      KeyEvent.KEYCODE_HEADSETHOOK,
      KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> true
      else -> false
    }

    if (HardwareShutterModule.enabled && isShutterKey) {
      if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
        HardwareShutterModule.emitShutter(event.keyCode)
      }
      return true
    }

    return super.dispatchKeyEvent(event)
  }
}
`;
      const lastBraceIndex = contents.lastIndexOf('}');
      if (lastBraceIndex === -1) {
        throw new Error('withVolumeShutter: Could not find closing brace in MainActivity.kt');
      }
      contents = contents.slice(0, lastBraceIndex) + dispatchBlock;
    }

    mod.modResults.contents = contents;
    return mod;
  });

  return config;
}

module.exports = withVolumeShutter;
