import { useEffect, useState, type ReactNode } from "react";
import { useHerTa } from "@/lib/store";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";
import { MobileShell } from "./mobile-shell";
import { bindThemeHost } from "@herta/plugin-sdk";
import { themeHost } from "@/lib/theme-host";
import { syncAndroidSystemBars } from "@/lib/android-bridge";
import { ActivityStatusBar } from "@/components/activity-status-bar";

/** Hardened theme host bridging the plugin-sdk registerTheme() contract. */
bindThemeHost((theme) => {
  const { unregister } = themeHost.applyLegacyTheme(theme);
  return { unregister };
});

export function AppShell({ children }: { children: ReactNode }) {
  const themeMode = useHerTa((s) => s.themeMode);

  useEffect(() => {
    const root = document.documentElement;
    const apply = (dark: boolean) => {
      root.classList.toggle("dark", dark);
      themeHost.setAppearance(dark ? "dark" : "light");
      syncAndroidSystemBars(dark);
    };
    if (themeMode === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      apply(mq.matches);
      const fn = (e: MediaQueryListEvent) => apply(e.matches);
      mq.addEventListener("change", fn);
      return () => mq.removeEventListener("change", fn);
    }
    apply(themeMode === "dark");
  }, [themeMode]);

  // Mobile action mode below 1024px matches the mobile shell layout.
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 1023px)").matches);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)");
    const fn = (e: MediaQueryListEvent) => setMobile(e.matches);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, []);

  if (mobile) {
    return (
      <>
        <MobileShell>{children}</MobileShell>
        <ActivityStatusBar mobile />
      </>
    );
  }
  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background">
      <Sidebar />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <Topbar />
        <main className="min-h-0 flex-1 overflow-y-auto">{children}</main>
      </div>
      <ActivityStatusBar />
    </div>
  );
}
