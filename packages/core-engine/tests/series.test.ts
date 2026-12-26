import { describe, expect, it } from "vitest";
import { buildNetWorthSeries } from "../src/index";

const tx = (date: string, amount = 100) => ({ date, type: "EXPENSE", amount });
const current = { net: 1_000, assets: 1_000, liabilities: 0 };

describe("buildNetWorthSeries", () => {
  it("returns daily buckets clamped to a 3-day span under 1M", () => {
    const s = buildNetWorthSeries({
      timeframe: "1M",
      today: "2026-01-20",
      transactions: [tx("2025-12-01"), tx("2025-12-03")],
      current,
    });
    expect(s.rawStart).toBe("2025-11-03");
    expect(s.windowStart).toBe("2025-12-01");
    expect(s.windowEnd).toBe("2025-12-03");
    expect(s.clamped).toBe(true);
    expect(s.granularity).toBe("daily");
    expect(s.points.map((p) => p.date)).toEqual(["2025-12-01", "2025-12-02", "2025-12-03"]);
  });

  it("rolls the last month back to Dec 20 for a 50-day span under 1M", () => {
    const s = buildNetWorthSeries({
      timeframe: "1M",
      today: "2026-02-01",
      transactions: [tx("2025-12-01"), tx("2026-01-20")],
      current,
    });
    expect(s.windowStart).toBe("2025-12-20");
    expect(s.windowEnd).toBe("2026-01-20");
    expect(s.clamped).toBe(false);
    expect(s.granularity).toBe("daily");
    expect(s.points).toHaveLength(32);
    expect(s.points[0].date).toBe("2025-12-20");
    expect(s.points.at(-1)?.date).toBe("2026-01-20");
    expect(s.points.at(-1)?.net).toBe(current.net);
  });

  it("clamps the same span to Dec 1 – Jan 20 under 3M and ALL", () => {
    const base = {
      today: "2026-02-01",
      transactions: [tx("2025-12-01"), tx("2026-01-20")],
      current,
    };
    for (const timeframe of ["3M", "ALL"] as const) {
      const s = buildNetWorthSeries({ ...base, timeframe });
      expect(s.windowStart).toBe("2025-12-01");
      expect(s.windowEnd).toBe("2026-01-20");
      expect(s.points[0].date).toBe("2025-12-01");
      expect(s.points.at(-1)?.date).toBe("2026-01-20");
    }
  });

  it("uses weekly buckets beyond 60 days and monthly buckets beyond 210", () => {
    const start = buildNetWorthSeries({
      timeframe: "3M", today: "2026-04-01", transactions: [tx("2025-12-01"), tx("2026-03-31")], current,
    });
    expect(start.granularity).toBe("weekly");
    expect(start.points[0].date >= "2025-12-01").toBe(true);
    expect(start.points.at(-1)?.date).toBe("2026-03-31");

    const long = buildNetWorthSeries({
      timeframe: "1Y", today: "2026-04-01", transactions: [tx("2024-01-15"), tx("2026-03-31")], current,
    });
    expect(long.granularity).toBe("monthly");
    expect(long.points[0].date).toBe("2025-03-31");
    expect(long.points.at(-1)?.date).toBe("2026-03-31");
  });

  it("renders one valid point for a single day of data", () => {
    const s = buildNetWorthSeries({ timeframe: "1M", today: "2026-01-20", transactions: [tx("2025-12-03")], current });
    expect(s.spanDays).toBe(1);
    expect(s.points).toEqual([{ date: "2025-12-03", net: 1000, cash: -100 }]);
  });
});
