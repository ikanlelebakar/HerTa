# Preserve @JavascriptInterface annotations and methods for WebView JS bridge
-keepattributes *Annotation*

-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Keep HerTa MainActivity and its __HERTA_ANDROID__ JS bridge inner class
-keep class app.herta.app.MainActivity { *; }
-keep class app.herta.app.MainActivity$* { *; }

# Keep generated Tauri / WRY Android bridge classes
-keep class app.herta.app.** { *; }
-keep class app.tauri.** { *; }
