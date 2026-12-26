import { create } from "zustand";

export type ActivityStatusKind = "idle" | "loading" | "success" | "error";

export interface ActivityStatusState {
  status: ActivityStatusKind;
  message: string;
  detail: string | null;
  progress: number | null;
  start: (message: string, detail?: string | null, progress?: number | null) => void;
  succeed: (message: string, detail?: string | null) => void;
  fail: (message: string, detail?: string | null) => void;
  dismiss: () => void;
}

let autoDismissTimer: ReturnType<typeof setTimeout> | null = null;
const SUCCESS_AUTO_DISMISS_MS = 4000;

function clearAutoDismiss() {
  if (autoDismissTimer) {
    clearTimeout(autoDismissTimer);
    autoDismissTimer = null;
  }
}

export const useActivityStatus = create<ActivityStatusState>((set) => ({
  status: "idle",
  message: "",
  detail: null,
  progress: null,

  start: (message, detail = null, progress = null) => {
    clearAutoDismiss();
    set({ status: "loading", message, detail, progress });
  },

  succeed: (message, detail = null) => {
    clearAutoDismiss();
    set({ status: "success", message, detail, progress: 100 });
    autoDismissTimer = setTimeout(() => {
      autoDismissTimer = null;
      set((state) => (state.status === "success" ? { status: "idle", message: "", detail: null, progress: null } : state));
    }, SUCCESS_AUTO_DISMISS_MS);
  },

  fail: (message, detail = null) => {
    clearAutoDismiss();
    set({ status: "error", message, detail, progress: null });
  },

  dismiss: () => {
    clearAutoDismiss();
    set({ status: "idle", message: "", detail: null, progress: null });
  },
}));

export const activityStatus = {
  start: (message: string, detail?: string | null, progress?: number | null) =>
    useActivityStatus.getState().start(message, detail, progress),
  succeed: (message: string, detail?: string | null) =>
    useActivityStatus.getState().succeed(message, detail),
  fail: (message: string, detail?: string | null) =>
    useActivityStatus.getState().fail(message, detail),
  dismiss: () => useActivityStatus.getState().dismiss(),
};
