const { withMainActivity } = require('@expo/config-plugins');

/**
 * Idempotent Expo config plugin that routes Android MainActivity.dispatchKeyEvent
 * and onWindowFocusChanged through the FieldWattShutter autolinked Expo module.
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

    const dispatchMarker = 'FieldWattShutterBridge.handleKeyEvent(this, event)';
    const focusMarker = 'FieldWattShutterBridge.onWindowFocusChanged(this, hasFocus)';

    if (!contents.includes(dispatchMarker) || !contents.includes(focusMarker)) {
      let additions = '';

      if (!contents.includes(dispatchMarker)) {
        additions += `
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (expo.modules.fieldwattshutter.FieldWattShutterBridge.handleKeyEvent(this, event)) {
      return true
    }
    return super.dispatchKeyEvent(event)
  }
`;
      }

      if (!contents.includes(focusMarker)) {
        additions += `
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    expo.modules.fieldwattshutter.FieldWattShutterBridge.onWindowFocusChanged(this, hasFocus)
  }
`;
      }

      const lastBraceIndex = contents.lastIndexOf('}');
      if (lastBraceIndex === -1) {
        throw new Error('withFieldWattShutter: Could not find closing brace in MainActivity.kt');
      }
      contents = contents.slice(0, lastBraceIndex) + additions + '}\n';
    }

    mod.modResults.contents = contents;
    return mod;
  });
}

module.exports = withFieldWattShutter;
