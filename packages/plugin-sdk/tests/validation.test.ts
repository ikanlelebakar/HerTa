import { describe, expect, it } from "vitest";
import {
  MAX_PLUGIN_BUNDLE_BYTES,
  isUrlAllowedByManifest,
  isValidAllowedDomain,
  sanitizeThemeTokens,
  validatePluginBundle,
  type PluginBundle,
} from "../src/index";

function validThemeBundle(): PluginBundle {
  return {
    formatVersion: 1,
    manifest: {
      manifestVersion: 1,
      id: "acme.slate-theme",
      name: "Slate Theme",
      version: "1.0.0",
      author: "Acme",
      description: "Clean monochrome slate theme.",
      capabilities: ["theme"],
      permissions: { readScopes: [], networkDomains: [] },
    },
    theme: {
      id: "slate",
      name: "Slate",
      light: {
        background: "#ffffff",
        foreground: "#09090b",
        "chart-1": "oklch(0.25 0.02 240)",
        "chart-2": "rgb(82, 82, 91)",
        "chart-3": "hsl(240 5% 65%)",
        radius: "10px",
        "font-sans": '"Inter", ui-sans-serif, sans-serif',
      },
      dark: {
        background: "#09090b",
        foreground: "#fafafa",
        radius: "0.5rem",
      },
    },
  };
}

describe("validatePluginBundle", () => {
  it("accepts a valid declarative theme bundle without workerCode", () => {
    const res = validatePluginBundle(validThemeBundle());
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.manifest.id).toBe("acme.slate-theme");
      expect(res.value.theme?.light?.radius).toBe("10px");
    }
  });

  it("rejects invalid plugin IDs, wildcards, private IPs, and localhost domains", () => {
    const bundle = validThemeBundle();
    bundle.manifest.id = "BAD ID!";
    bundle.manifest.permissions.networkDomains = [
      "*.example.com",
      "127.0.0.1",
      "10.0.0.5",
      "localhost",
      "internal.local",
      "api.valid.example",
    ];
    const res = validatePluginBundle(bundle);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      const paths = res.issues.map((i) => i.path);
      expect(paths).toContain("manifest.id");
      expect(paths).toContain("manifest.permissions.networkDomains[0]");
      expect(paths).toContain("manifest.permissions.networkDomains[1]");
      expect(paths).toContain("manifest.permissions.networkDomains[2]");
      expect(paths).toContain("manifest.permissions.networkDomains[3]");
      expect(paths).toContain("manifest.permissions.networkDomains[4]");
      expect(paths).not.toContain("manifest.permissions.networkDomains[5]");
    }
  });

  it("rejects oversized bundles exceeding 512 KB", () => {
    const bundle = validThemeBundle();
    bundle.workerCode = "a".repeat(MAX_PLUGIN_BUNDLE_BYTES + 1024);
    const res = validatePluginBundle(bundle);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues[0].message).toMatch(/limit/i);
    }
  });

  it("rejects capability-to-payload mismatches", () => {
    const bundle = validThemeBundle();
    bundle.manifest.capabilities = ["importer"];
    delete bundle.theme;
    const res = validatePluginBundle(bundle);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => i.path === "workerCode")).toBe(true);
    }
  });
});

describe("sanitizeThemeTokens", () => {
  it("accepts valid color formats, radius, and font tokens", () => {
    const { sanitized, rejected } = sanitizeThemeTokens({
      background: "#ffffff",
      foreground: "#09090bff",
      primary: "rgb(9, 9, 11)",
      secondary: "hsl(240 5% 96%)",
      "chart-1": "oklch(0.3 0.05 260)",
      radius: "12px",
      "font-mono": '"Geist Mono", monospace',
    });
    expect(rejected).toEqual([]);
    expect(Object.keys(sanitized)).toHaveLength(7);
  });

  it("rejects url(), @import, CSS injection, expression(), and unknown keys", () => {
    const { sanitized, rejected } = sanitizeThemeTokens({
      background: "url(https://evil.com/leak.png)",
      foreground: "#000; color: red",
      card: "@import 'https://evil.com/x.css'",
      muted: "expression(alert(1))",
      radius: "999px",
      "evil-prop": "#111111",
    });
    expect(Object.keys(sanitized)).toHaveLength(0);
    expect(rejected.map((r) => r.key).sort()).toEqual([
      "background",
      "card",
      "evil-prop",
      "foreground",
      "muted",
      "radius",
    ]);
  });
});

describe("domain allowlist helpers", () => {
  it("enforces https, exact hostname match, and no embedded credentials", () => {
    expect(isValidAllowedDomain("api.allowed.example")).toBe(true);
    expect(isValidAllowedDomain("*.allowed.example")).toBe(false);
    expect(isValidAllowedDomain("127.0.0.1")).toBe(false);

    expect(isUrlAllowedByManifest("https://api.allowed.example/rates", ["api.allowed.example"])).toBe(true);
    expect(isUrlAllowedByManifest("http://api.allowed.example/rates", ["api.allowed.example"])).toBe(false);
    expect(isUrlAllowedByManifest("https://user:pass@api.allowed.example/rates", ["api.allowed.example"])).toBe(false);
    expect(isUrlAllowedByManifest("https://sub.api.allowed.example/rates", ["api.allowed.example"])).toBe(false);
  });
});
