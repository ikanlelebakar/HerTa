import {
  sanitizeThemeTokens,
  type PluginThemeDefinition,
  type Theme,
  type ThemeTokens,
} from "@herta/plugin-sdk";

export type ResolvedAppearance = "light" | "dark";

export interface StyleTarget {
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): string;
  };
}

export interface ThemeApplyReport {
  applied: string[];
  rejected: { key: string; reason: string }[];
}

export interface ThemeHost {
  applyTheme(theme: PluginThemeDefinition | null, appearance?: ResolvedAppearance): ThemeApplyReport;
  applyLegacyTheme(theme: Theme): { unregister(): void; report: ThemeApplyReport };
  setAppearance(appearance: ResolvedAppearance): ThemeApplyReport;
  clearTheme(): void;
  getActiveTheme(): PluginThemeDefinition | null;
  getAppliedProperties(): string[];
}

function defaultTarget(): StyleTarget | null {
  if (typeof document === "undefined" || !document.documentElement) return null;
  return document.documentElement;
}

/**
 * Hardened Theme Host: applies ONLY allowlisted, sanitized CSS custom properties
 * matching the resolved appearance, and cleans up ONLY properties it set.
 */
export function createThemeHost(resolveTarget: () => StyleTarget | null = defaultTarget): ThemeHost {
  let activeTheme: PluginThemeDefinition | null = null;
  let currentAppearance: ResolvedAppearance = "light";
  const appliedProperties = new Set<string>();

  const removeApplied = () => {
    const target = resolveTarget();
    if (target) {
      for (const prop of appliedProperties) {
        target.style.removeProperty(prop);
      }
    }
    appliedProperties.clear();
  };

  const applyTokens = (tokens: Partial<ThemeTokens> | undefined): ThemeApplyReport => {
    removeApplied();
    if (!tokens) return { applied: [], rejected: [] };
    const { sanitized, rejected } = sanitizeThemeTokens(tokens);
    const target = resolveTarget();
    const applied: string[] = [];
    if (target) {
      for (const [key, value] of Object.entries(sanitized)) {
        if (typeof value !== "string") continue;
        const prop = `--${key}`;
        target.style.setProperty(prop, value);
        appliedProperties.add(prop);
        applied.push(prop);
      }
    }
    return { applied, rejected };
  };

  const renderActive = (): ThemeApplyReport => {
    if (!activeTheme) {
      removeApplied();
      return { applied: [], rejected: [] };
    }
    const tokens = currentAppearance === "dark" ? activeTheme.dark : activeTheme.light;
    return applyTokens(tokens);
  };

  return {
    applyTheme(theme, appearance) {
      if (appearance) currentAppearance = appearance;
      activeTheme = theme;
      return renderActive();
    },

    applyLegacyTheme(theme) {
      const def: PluginThemeDefinition = {
        id: theme.id,
        name: theme.name,
        [theme.appearance]: theme.tokens,
      };
      activeTheme = def;
      currentAppearance = theme.appearance;
      const report = renderActive();
      return {
        report,
        unregister: () => {
          if (activeTheme?.id === theme.id) {
            activeTheme = null;
            removeApplied();
          }
        },
      };
    },

    setAppearance(appearance) {
      currentAppearance = appearance;
      return renderActive();
    },

    clearTheme() {
      activeTheme = null;
      removeApplied();
    },

    getActiveTheme() {
      return activeTheme;
    },

    getAppliedProperties() {
      return [...appliedProperties];
    },
  };
}

export const themeHost = createThemeHost();
