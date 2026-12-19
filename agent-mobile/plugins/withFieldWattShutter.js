const { withMainActivity } = require('@expo/config-plugins');

/**
 * Idempotent Expo config plugin that routes Android MainActivity.dispatchKeyEvent
 * through the FieldWattShutter autolinked Expo module when the in-app camera is active.
 */
function withFieldWattShutter(config) {
  return withMainActivity(config, (mod) => {
    let contents = mod.modResults.contents;

    if (!contents.includes('import android.view.KeyEvent')) {
      if (contents.includes('import android.os.Bundle')) {
        contents = contents.replace(
          'import android.os.Bundle',
          'import android.os.Bundle\nimport android.view.KeyEvent'
        );
      } else {
        contents = contents.replace(
          'import com.facebook.react.ReactActivity',
          'import android.view.KeyEvent\nimport com.facebook.react.ReactActivity'
        );
      }
    }

    const marker = 'FieldWattShutterBridge.handleKeyEvent(this, event)';
    if (!contents.includes(marker)) {
      const dispatchOverride = `
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (expo.modules.fieldwattshutter.FieldWattShutterBridge.handleKeyEvent(this, event)) {
      return true
    }
    return super.dispatchKeyEvent(event)
  }
}
`;
      const lastBraceIndex = contents.lastIndexOf('}');
      if (lastBraceIndex === -1) {
        throw new Error('withFieldWattShutter: Could not find closing brace in MainActivity.kt');
      }
      contents = contents.slice(0, lastBraceIndex) + dispatchOverride;
    }

    mod.modResults.contents = contents;
    return mod;
  });
}

module.exports = withFieldWattShutter;
