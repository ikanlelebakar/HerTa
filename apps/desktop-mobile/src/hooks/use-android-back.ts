import { useEffect, useRef } from "react";
import {
  ANDROID_BACK_EVENT,
  dismissTopOverlay,
  minimizeAndroidApp,
} from "@/lib/android-bridge";

export interface UseAndroidBackOptions {
  pathname: string;
  navigate: (to: string | number) => void;
  onExitPromptChange: (visible: boolean) => void;
  exitWindowMs?: number;
}

export interface AndroidBackController {
  onPathChange(pathname: string): void;
  handleBackEvent(event: Pick<Event, "preventDefault">): void;
  dispose(): void;
}

/**
 * Pure controller behind `useAndroidBackNavigation`:
 * 1. Close topmost open modal/sheet/drawer.
 * 2. Navigate back in-app (or return to `/` Dashboard).
 * 3. On root Dashboard, double-back within `exitWindowMs` minimizes the app cleanly.
 */
export function createAndroidBackController(options: {
  initialPathname: string;
  navigate: (to: string | number) => void;
  onExitPromptChange: (visible: boolean) => void;
  exitWindowMs?: number;
}): AndroidBackController {
  const exitWindowMs = options.exitWindowMs ?? 2000;
  let currentPathname = options.initialPathname;
  let historyStack: string[] = [options.initialPathname];
  let lastRootBackAt = 0;
  let promptTimer: ReturnType<typeof setTimeout> | null = null;

  const clearExitPrompt = () => {
    if (promptTimer) {
      clearTimeout(promptTimer);
      promptTimer = null;
    }
    lastRootBackAt = 0;
    options.onExitPromptChange(false);
  };

  return {
    onPathChange(pathname: string) {
      currentPathname = pathname;
      if (historyStack[historyStack.length - 1] !== pathname) {
        if (pathname === "/") {
          historyStack = ["/"];
        } else {
          historyStack.push(pathname);
        }
      }
      if (promptTimer) clearExitPrompt();
    },

    handleBackEvent(event: Pick<Event, "preventDefault">) {
      event.preventDefault();

      if (dismissTopOverlay()) {
        clearExitPrompt();
        return;
      }

      if (currentPathname !== "/") {
        clearExitPrompt();
        if (historyStack.length > 1) {
          historyStack.pop();
          options.navigate(-1);
        } else {
          options.navigate("/");
        }
        return;
      }

      const now = Date.now();
      if (lastRootBackAt > 0 && now - lastRootBackAt <= exitWindowMs) {
        clearExitPrompt();
        minimizeAndroidApp();
        return;
      }

      lastRootBackAt = now;
      options.onExitPromptChange(true);
      if (promptTimer) clearTimeout(promptTimer);
      promptTimer = setTimeout(() => {
        lastRootBackAt = 0;
        promptTimer = null;
        options.onExitPromptChange(false);
      }, exitWindowMs);
    },

    dispose() {
      if (promptTimer) {
        clearTimeout(promptTimer);
        promptTimer = null;
      }
    },
  };
}

export function useAndroidBackNavigation({
  pathname,
  navigate,
  onExitPromptChange,
  exitWindowMs = 2000,
}: UseAndroidBackOptions): void {
  const navigateRef = useRef(navigate);
  const promptRef = useRef(onExitPromptChange);
  const controllerRef = useRef<AndroidBackController | null>(null);

  navigateRef.current = navigate;
  promptRef.current = onExitPromptChange;

  if (!controllerRef.current) {
    controllerRef.current = createAndroidBackController({
      initialPathname: pathname,
      navigate: (to) => navigateRef.current(to),
      onExitPromptChange: (visible) => promptRef.current(visible),
      exitWindowMs,
    });
  }

  useEffect(() => {
    controllerRef.current?.onPathChange(pathname);
  }, [pathname]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.__HERTA_BACK_HANDLER_ACTIVE__ = true;
    const onBack = (event: Event) => controllerRef.current?.handleBackEvent(event);
    window.addEventListener(ANDROID_BACK_EVENT, onBack);
    return () => {
      window.removeEventListener(ANDROID_BACK_EVENT, onBack);
      window.__HERTA_BACK_HANDLER_ACTIVE__ = false;
      controllerRef.current?.dispose();
    };
  }, []);
}
