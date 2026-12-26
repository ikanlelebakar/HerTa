import { saveAndroidTextFile } from "@/lib/android-bridge";
import { activityStatus } from "@/lib/activity-status";

export interface DownloadTextFileOptions {
  fileName: string;
  content: string;
  mimeType?: string;
  loadingLabel?: string;
  successLabel?: string;
  errorLabel?: string;
}

export type DownloadTextFileResult =
  | { ok: true; location: string }
  | { ok: false; error: string };

/**
 * Cross-platform text file export:
 * - On Android WebView, delegates to `MainActivity.kt` (`MediaStore.Downloads`, zero storage permission on Android 10+).
 * - On Desktop/Web, triggers a standard Blob download.
 * Reports progress and outcome into the global `ActivityStatusBar`.
 */
export function downloadTextFile({
  fileName,
  content,
  mimeType = "text/plain;charset=utf-8",
  loadingLabel,
  successLabel,
  errorLabel,
}: DownloadTextFileOptions): DownloadTextFileResult {
  activityStatus.start(loadingLabel ?? `Saving ${fileName}...`, fileName);

  const androidResult = saveAndroidTextFile(fileName, content, mimeType.split(";")[0]);
  if (androidResult) {
    if (androidResult.ok) {
      activityStatus.succeed(successLabel ?? `Saved ${fileName}`, androidResult.location);
      return androidResult;
    }
    activityStatus.fail(errorLabel ?? `Could not save ${fileName}`, androidResult.error);
    return androidResult;
  }

  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    activityStatus.succeed(successLabel ?? `Saved ${fileName}`, fileName);
    return { ok: true, location: fileName };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    activityStatus.fail(errorLabel ?? `Could not save ${fileName}`, reason);
    return { ok: false, error: reason };
  }
}
