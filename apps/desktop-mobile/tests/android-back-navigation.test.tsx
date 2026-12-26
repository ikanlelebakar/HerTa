import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ANDROID_BACK_EVENT,
  registerBackDismissHandler,
} from "../src/lib/android-bridge";
import { createAndroidBackController } from "../src/hooks/use-android-back";

describe("Android back navigation controller", () => {
  const origWindow = globalThis.window;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(globalThis, "window", {
      value: origWindow,
      configurable: true,
      writable: true,
    });
  });

  it("closes topmost overlay first, then navigates back, then double-backs on root to minimizeApp", () => {
    const minimizeApp = vi.fn();
    const target = new EventTarget();
    Object.defineProperty(globalThis, "window", {
      value: {
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
        __HERTA_ANDROID__: {
          hasAllFilesAccess: () => true,
          requestAllFilesAccess: () => undefined,
          minimizeApp,
        },
      },
      configurable: true,
      writable: true,
    });

    const navigate = vi.fn();
    const onExitPromptChange = vi.fn();
    const controller = createAndroidBackController({
      initialPathname: "/",
      navigate,
      onExitPromptChange,
      exitWindowMs: 2000,
    });

    const listener = (ev: Event) => controller.handleBackEvent(ev);
    window.addEventListener(ANDROID_BACK_EVENT, listener);

    const fireBack = () => {
      const ev = new Event(ANDROID_BACK_EVENT, { cancelable: true });
      window.dispatchEvent(ev);
      return ev;
    };

    // Move to /settings so in-app stack is ["/", "/settings"]
    controller.onPathChange("/settings");

    // 1. Registered overlay closes first (LIFO)
    const closeBottom = vi.fn(() => true);
    const closeTop = vi.fn(() => true);
    const unregBottom = registerBackDismissHandler(closeBottom);
    const unregTop = registerBackDismissHandler(closeTop);

    const ev1 = fireBack();
    expect(ev1.defaultPrevented).toBe(true);
    expect(closeTop).toHaveBeenCalledTimes(1);
    expect(closeBottom).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(minimizeApp).not.toHaveBeenCalled();

    unregTop();
    unregBottom();

    // 2. Next back press on /settings navigates back in-app (-1)
    fireBack();
    expect(navigate).toHaveBeenCalledWith(-1);
    expect(minimizeApp).not.toHaveBeenCalled();

    // Direct deep route with no prior history falls back to "/"
    const deepController = createAndroidBackController({
      initialPathname: "/settings",
      navigate,
      onExitPromptChange,
    });
    navigate.mockClear();
    deepController.handleBackEvent(new Event(ANDROID_BACK_EVENT, { cancelable: true }));
    expect(navigate).toHaveBeenCalledWith("/");
    deepController.dispose();

    // Return to root "/"
    controller.onPathChange("/");
    onExitPromptChange.mockClear();

    // 3. First back press at root shows exit prompt, does not minimize
    fireBack();
    expect(onExitPromptChange).toHaveBeenCalledWith(true);
    expect(minimizeApp).not.toHaveBeenCalled();

    // After timeout expires (>2000ms), prompt hides and next press prompts again
    vi.advanceTimersByTime(2100);
    expect(onExitPromptChange).toHaveBeenLastCalledWith(false);

    fireBack();
    expect(onExitPromptChange).toHaveBeenLastCalledWith(true);
    expect(minimizeApp).not.toHaveBeenCalled();

    // 4. Second back press within 2000ms minimizes the app cleanly
    vi.advanceTimersByTime(500);
    fireBack();
    expect(onExitPromptChange).toHaveBeenLastCalledWith(false);
    expect(minimizeApp).toHaveBeenCalledTimes(1);

    window.removeEventListener(ANDROID_BACK_EVENT, listener);
    controller.dispose();
  });
});
