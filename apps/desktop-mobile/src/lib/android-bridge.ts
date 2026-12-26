/**
 * Native Android bridge (`window.__HERTA_ANDROID__`) exposed by `MainActivity.kt`.
 * Safe no-op fallbacks on desktop, iOS, and browser environments.
 */

export interface HerTaAndroidBridge {
  hasAllFilesAccess(): boolean;
  requestAllFilesAccess(): void;
  minimizeApp(): void;
  setSystemBarsTheme?(isDark: boolean): void;
  saveTextFile?(fileName: string, content: string, mimeType: string): string;
}

export type AndroidSaveFileResult =
  | { ok: true; location: string }
  | { ok: false; error: string };

declare global {
  interface Window {
    __HERTA_ANDROID__?: HerTaAndroidBridge;
    __HERTA_BACK_HANDLER_ACTIVE__?: boolean;
  }
}

export const ANDROID_BACK_EVENT = "herta:android-back";

export function getAndroidBridge(): HerTaAndroidBridge | null {
  if (typeof window === "undefined") return null;
  return window.__HERTA_ANDROID__ ?? null;
}

export function isNativeAndroid(): boolean {
  return getAndroidBridge() !== null;
}

export function hasAndroidAllFilesAccess(): boolean {
  const bridge = getAndroidBridge();
  if (!bridge) return true;
  try {
    return Boolean(bridge.hasAllFilesAccess());
  } catch {
    return false;
  }
}

export function requestAndroidAllFilesAccess(): boolean {
  const bridge = getAndroidBridge();
  if (!bridge) return false;
  try {
    bridge.requestAllFilesAccess();
    return true;
  } catch {
    return false;
  }
}

export function minimizeAndroidApp(): boolean {
  const bridge = getAndroidBridge();
  if (!bridge) return false;
  try {
    bridge.minimizeApp();
    return true;
  } catch {
    return false;
  }
}

export function syncAndroidSystemBars(isDark: boolean): void {
  const bridge = getAndroidBridge();
  if (!bridge?.setSystemBarsTheme) return;
  try {
    bridge.setSystemBarsTheme(isDark);
  } catch {
    /* ignore bridge errors on unsupported devices */
  }
}

export function saveAndroidTextFile(
  fileName: string,
  content: string,
  mimeType: string,
): AndroidSaveFileResult | null {
  const bridge = getAndroidBridge();
  if (!bridge?.saveTextFile) return null;
  try {
    const raw = bridge.saveTextFile(fileName, content, mimeType);
    const parsed = JSON.parse(raw) as Partial<AndroidSaveFileResult>;
    if (parsed.ok === true && typeof parsed.location === "string") {
      return { ok: true, location: parsed.location };
    }
    return {
      ok: false,
      error:
        typeof (parsed as { error?: unknown }).error === "string"
          ? (parsed as { error: string }).error
          : "Failed to save file on Android",
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** True when a path targets Android shared external storage requiring All Files Access on Android 11+. */
export function isSharedExternalStoragePath(path: string): boolean {
  const normalized = path.trim();
  return (
    normalized.startsWith("/storage/emulated/") ||
    normalized.startsWith("/sdcard/") ||
    normalized === "/sdcard"
  );
}

type DismissHandler = () => boolean;
const dismissStack: DismissHandler[] = [];

/**
 * Register a dismissible overlay handler (LIFO). Return `true` when it closed an open overlay.
 */
export function registerBackDismissHandler(handler: DismissHandler): () => void {
  dismissStack.push(handler);
  return () => {
    const idx = dismissStack.lastIndexOf(handler);
    if (idx !== -1) dismissStack.splice(idx, 1);
  };
}

/** Attempt to close the topmost registered overlay or open Radix dialog/drawer. */
export function dismissTopOverlay(): boolean {
  for (let i = dismissStack.length - 1; i >= 0; i -= 1) {
    if (dismissStack[i]()) return true;
  }
  if (typeof document === "undefined") return false;
  const openDialogs = document.querySelectorAll<HTMLElement>(
    '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
  );
  if (openDialogs.length === 0) return false;
  const top = openDialogs[openDialogs.length - 1];
  top.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }),
  );
  return true;
}
