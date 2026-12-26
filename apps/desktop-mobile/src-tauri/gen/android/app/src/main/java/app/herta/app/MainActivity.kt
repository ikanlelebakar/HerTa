package app.herta.app

import android.content.ContentValues
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import java.io.File
import org.json.JSONObject

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false

  private var activeWebView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    val nightMode =
      (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
        Configuration.UI_MODE_NIGHT_YES
    enableEdgeToEdge(
      statusBarStyle =
        if (nightMode) SystemBarStyle.dark(Color.TRANSPARENT)
        else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
      navigationBarStyle =
        if (nightMode) SystemBarStyle.dark(Color.TRANSPARENT)
        else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    applySystemBarsTheme(nightMode)

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val webView = activeWebView
          if (webView == null) {
            moveTaskToBack(true)
            return
          }
          val script =
            """
            (function() {
              if (!window.__HERTA_BACK_HANDLER_ACTIVE__) return "unhandled";
              var ev = new CustomEvent("herta:android-back", { cancelable: true });
              window.dispatchEvent(ev);
              return ev.defaultPrevented ? "handled" : "unhandled";
            })();
            """.trimIndent()
          webView.evaluateJavascript(script) { result ->
            if (result == null || !result.contains("handled")) {
              if (webView.canGoBack()) {
                webView.goBack()
              } else {
                moveTaskToBack(true)
              }
            }
          }
        }
      },
    )
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    activeWebView = webView
    webView.addJavascriptInterface(HerTaAndroidBridge(), "__HERTA_ANDROID__")
  }

  private fun applySystemBarsTheme(isDark: Boolean) {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = !isDark
    controller.isAppearanceLightNavigationBars = !isDark
  }

  private inner class HerTaAndroidBridge {
    @JavascriptInterface
    fun hasAllFilesAccess(): Boolean {
      return if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
        true
      } else {
        Environment.isExternalStorageManager()
      }
    }

    @JavascriptInterface
    fun requestAllFilesAccess() {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
      runOnUiThread {
        val scopedIntent =
          Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
            data = Uri.parse("package:$packageName")
          }
        if (scopedIntent.resolveActivity(packageManager) != null) {
          startActivity(scopedIntent)
        } else {
          startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
        }
      }
    }

    @JavascriptInterface
    fun minimizeApp() {
      runOnUiThread { moveTaskToBack(true) }
    }

    @JavascriptInterface
    fun setSystemBarsTheme(isDark: Boolean) {
      runOnUiThread { applySystemBarsTheme(isDark) }
    }

    @JavascriptInterface
    fun saveTextFile(fileName: String, content: String, mimeType: String): String {
      val safeName =
        fileName
          .trim()
          .replace(Regex("""[/\\:*?"<>|]+"""), "_")
          .trimStart('.')
          .ifEmpty { "herta-export.txt" }
      val safeMime = mimeType.trim().ifEmpty { "text/plain" }

      return try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          val values =
            ContentValues().apply {
              put(MediaStore.Downloads.DISPLAY_NAME, safeName)
              put(MediaStore.Downloads.MIME_TYPE, safeMime)
              put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
              put(MediaStore.Downloads.IS_PENDING, 1)
            }
          val resolver = applicationContext.contentResolver
          val uri =
            resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
              ?: return JSONObject()
                .put("ok", false)
                .put("error", "Failed to create Downloads entry")
                .toString()
          try {
            resolver.openOutputStream(uri)?.use { stream ->
              stream.write(content.toByteArray(Charsets.UTF_8))
              stream.flush()
            } ?: throw IllegalStateException("Unable to open output stream for Downloads")
            val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
            resolver.update(uri, done, null, null)
          } catch (inner: Exception) {
            resolver.delete(uri, null, null)
            throw inner
          }
          JSONObject().put("ok", true).put("location", "Downloads/$safeName").toString()
        } else {
          @Suppress("DEPRECATION")
          val targetDir =
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
              ?.takeIf { it.exists() || it.mkdirs() }
              ?: getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
              ?: filesDir
          val outFile = File(targetDir, safeName)
          outFile.writeText(content, Charsets.UTF_8)
          JSONObject().put("ok", true).put("location", outFile.absolutePath).toString()
        }
      } catch (error: Exception) {
        JSONObject()
          .put("ok", false)
          .put("error", error.message ?: "Failed to save file on Android")
          .toString()
      }
    }
  }
}
