import type { AutoCategorizationRule } from "@herta/core-engine";

/** First matching active rule wins; lower priority number is checked first. */
export function matchRule(description: string, rules: AutoCategorizationRule[]): AutoCategorizationRule | undefined {
  const text = description.trim().toLowerCase();
  if (!text) return undefined;
  return [...rules]
    .filter((rule) => rule.active !== false)
    .sort((a, b) => a.priority - b.priority)
    .find((rule) => {
      const pattern = rule.pattern.trim().toLowerCase();
      if (!pattern) return false;
      switch (rule.matchType ?? "contains") {
        case "startsWith":
          return text.startsWith(pattern);
        case "exact":
          return text === pattern;
        case "regex":
          try {
            return new RegExp(rule.pattern, "i").test(description);
          } catch {
            return false;
          }
        default:
          return text.includes(pattern);
      }
    });
}
