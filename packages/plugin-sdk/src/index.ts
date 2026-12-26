/**
 * @herta/plugin-sdk v1 — Sandboxed Plugin SDK for HerTa.
 */

export * from "./types";
export * from "./validation";
export * from "./sandbox";
export * from "./reference-plugins";

import type { Theme } from "./types";

type Register = (theme: Theme) => { unregister(): void };

let registry: Register | null = null;

export function bindThemeHost(host: Register) {
  registry = host;
}

export const registerTheme: Register = (theme) => {
  if (!registry) throw new Error("Theme host not ready");
  return registry(theme);
};
