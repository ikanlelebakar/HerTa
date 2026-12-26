import { describe, expect, it } from "vitest";
import { createThemeHost, type StyleTarget } from "@/lib/theme-host";

function createFakeRoot(): { root: StyleTarget; styles: Map<string, string> } {
  const styles = new Map<string, string>([["color-scheme", "light"]]);
  return {
    styles,
    root: {
      style: {
        setProperty(name: string, value: string) {
          styles.set(name, value);
        },
        removeProperty(name: string) {
          const prev = styles.get(name) ?? "";
          styles.delete(name);
          return prev;
        },
      },
    },
  };
}

describe("themeHost", () => {
  it("applies sanitized light/dark tokens including chart & radius, blocks url(), and preserves unrelated inline styles", () => {
    const { root, styles } = createFakeRoot();
    const host = createThemeHost(() => root);

    const report = host.applyTheme(
      {
        id: "slate",
        name: "Slate",
        light: {
          background: "#f8fafc",
          "chart-1": "#0f172a",
          radius: "12px",
          // malicious value must be rejected
          card: "url(https://evil.example/leak.svg)",
          // unknown property must be rejected
          ...({ "evil-var": "#123456" } as Record<string, string>),
        },
        dark: {
          background: "#020617",
          "chart-1": "#e2e8f0",
          radius: "6px",
        },
      },
      "light",
    );

    expect(report.applied).toEqual(["--background", "--chart-1", "--radius"]);
    expect(report.rejected.map((r) => r.key).sort()).toEqual(["card", "evil-var"]);
    expect(styles.get("--background")).toBe("#f8fafc");
    expect(styles.get("--chart-1")).toBe("#0f172a");
    expect(styles.get("--radius")).toBe("12px");
    expect(styles.has("--card")).toBe(false);
    expect(styles.get("color-scheme")).toBe("light");

    // Switching appearance swaps to dark tokens cleanly
    host.setAppearance("dark");
    expect(styles.get("--background")).toBe("#020617");
    expect(styles.get("--chart-1")).toBe("#e2e8f0");
    expect(styles.get("--radius")).toBe("6px");

    // Clearing theme removes ONLY plugin-applied vars, preserving unrelated inline styles
    host.clearTheme();
    expect(styles.has("--background")).toBe(false);
    expect(styles.has("--chart-1")).toBe(false);
    expect(styles.has("--radius")).toBe(false);
    expect(styles.get("color-scheme")).toBe("light");
  });
});
