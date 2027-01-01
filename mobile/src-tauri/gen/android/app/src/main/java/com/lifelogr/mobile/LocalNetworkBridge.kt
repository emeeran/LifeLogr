package com.lifelogr.mobile

import android.content.pm.PackageManager
import android.os.Build
import android.webkit.JavascriptInterface
import android.webkit.WebView

/**
 * Lets the web UI check and request Android 17's local network permission.
 * Without it, Android silently drops the sync engine's connections to the
 * desktop. Used by frontend/src/utils/localNetwork.ts.
 */
class LocalNetworkBridge(private val activity: MainActivity, private val webView: WebView) {
  @JavascriptInterface
  fun granted(): Boolean =
    Build.VERSION.SDK_INT < 37 ||
      activity.checkSelfPermission(PERMISSION) == PackageManager.PERMISSION_GRANTED

  /** Shows Android's prompt, then fires `lifelogr-local-network` on window. */
  @JavascriptInterface
  fun request() {
    activity.runOnUiThread {
      activity.requestPermissions(arrayOf(PERMISSION)) { _ ->
        webView.evaluateJavascript(
          "window.dispatchEvent(new Event('lifelogr-local-network'))",
          null,
        )
      }
    }
  }

  companion object {
    private const val PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
  }
}
