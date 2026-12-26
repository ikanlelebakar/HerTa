import { expect, test, type Page } from "@playwright/test";
import { isMobile, stubExternal } from "./helpers";

interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
}

async function expectNoHorizontalOverflow(page: Page, context: string) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth, `${context}: document horizontal overflow`).toBeLessThanOrEqual(innerWidth + 1);
}

async function expectSidebarGeometry(page: Page, context: string, expectCollapsed: boolean) {
  const sidebar = page.locator("aside");
  await expect(sidebar).toBeVisible();
  await expect(sidebar).toHaveAttribute("data-collapsed", expectCollapsed ? "true" : "false");

  const linkMetrics = await sidebar.locator("nav a").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        label: el.textContent?.trim() ?? "",
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        width: r.width,
        height: r.height,
      };
    }),
  );

  expect(linkMetrics.length, `${context}: expected 12 sidebar links`).toBe(12);
  for (let i = 0; i < linkMetrics.length; i += 1) {
    const cur = linkMetrics[i];
    if (expectCollapsed) {
      expect(cur.width, `${context}: collapsed icon "${cur.label}" width`).toBeGreaterThanOrEqual(32);
      expect(cur.height, `${context}: collapsed icon "${cur.label}" height`).toBeGreaterThanOrEqual(32);
    }
    if (i > 0) {
      const prev = linkMetrics[i - 1];
      expect(
        prev.bottom,
        `${context}: sidebar link "${prev.label}" overlaps "${cur.label}"`,
      ).toBeLessThanOrEqual(cur.top + 1);
    }
  }
}

async function expectCardContainment(page: Page, context: string) {
  const violations = await page.evaluate(() => {
    const issues: string[] = [];
    const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-card]"));
    for (const card of cards) {
      const cardRect = card.getBoundingClientRect();
      if (cardRect.width === 0 || cardRect.height === 0) continue;

      const controls = card.querySelectorAll<HTMLElement>('button, [role="tab"]');
      for (const el of controls) {
        if (el.closest("table")) continue; // Table controls live inside overflow-x-auto scroll wrappers
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;

        const label = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40);
        if (r.left < cardRect.left - 1.5) {
          issues.push(`"${label}" left (${r.left.toFixed(1)}) < card left (${cardRect.left.toFixed(1)})`);
        }
        if (r.right > cardRect.right + 1.5) {
          issues.push(`"${label}" right (${r.right.toFixed(1)}) > card right (${cardRect.right.toFixed(1)})`);
        }
        if (el.scrollWidth > el.clientWidth + 2) {
          issues.push(`"${label}" clips horizontally (${el.scrollWidth} > ${el.clientWidth})`);
        }
      }
    }
    return issues;
  });

  expect(violations, `${context}: card control overflow/clipping`).toEqual([]);
}

async function expectKpiCardsContained(page: Page, context: string) {
  const cards = page.locator("[data-stat-card]");
  const count = await cards.count();
  expect(count, `${context}: expected KPI cards`).toBeGreaterThan(0);

  const metrics = await cards.evaluateAll((els) =>
    els.map((card, index) => {
      const valueEl = card.querySelector("[data-stat-value]");
      const cardRect = card.getBoundingClientRect();
      const valueRect = valueEl ? valueEl.getBoundingClientRect() : null;
      return {
        index,
        text: valueEl?.textContent?.trim() ?? "",
        cardRight: cardRect.right,
        cardLeft: cardRect.left,
        valueRight: valueRect?.right ?? 0,
        valueLeft: valueRect?.left ?? 0,
        valueScrollWidth: valueEl?.scrollWidth ?? 0,
        valueClientWidth: valueEl?.clientWidth ?? 0,
      };
    }),
  );

  for (const m of metrics) {
    expect(m.valueLeft, `${context} KPI[${m.index}] "${m.text}" left bound`).toBeGreaterThanOrEqual(m.cardLeft - 1);
    expect(m.valueRight, `${context} KPI[${m.index}] "${m.text}" right bound`).toBeLessThanOrEqual(m.cardRight + 1);
    expect(m.valueScrollWidth, `${context} KPI[${m.index}] "${m.text}" text clipping`).toBeLessThanOrEqual(
      m.valueClientWidth + 1,
    );
  }
}

async function expectRecommendedBadgeContained(page: Page, context: string) {
  const syncthingCard = page.locator('[role="tab"][data-provider="syncthing"]');
  const supabaseCard = page.locator('[role="tab"][data-provider="supabase"]');
  const badge = syncthingCard.getByText("Recommended", { exact: true });

  await expect(syncthingCard).toBeVisible();
  await expect(supabaseCard).toBeVisible();
  await expect(badge).toBeVisible();

  const [syncthingRect, supabaseRect, badgeRect] = await Promise.all([
    syncthingCard.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    }),
    supabaseCard.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    }),
    badge.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    }),
  ]);

  expect(badgeRect.left, `${context}: Recommended badge left bound`).toBeGreaterThanOrEqual(syncthingRect.left - 1);
  expect(badgeRect.right, `${context}: Recommended badge right bound`).toBeLessThanOrEqual(syncthingRect.right + 1);
  expect(rectsIntersect(badgeRect, supabaseRect), `${context}: Recommended badge overlaps Supabase card`).toBe(false);
}

const DESKTOP_VIEWPORTS = [
  { width: 1024, height: 680, expectCollapsed: true },
  { width: 1280, height: 720, expectCollapsed: false },
  { width: 1440, height: 900, expectCollapsed: false },
] as const;

const SETTINGS_TABS = [
  "General",
  "Appearance & Navigation",
  "Modules",
  "Sync & Backup",
  "Plugins & Importers",
] as const;

for (const vp of DESKTOP_VIEWPORTS) {
  test(`desktop full-app responsive layout holds at ${vp.width}x${vp.height}`, async ({ page }) => {
    test.skip(isMobile(), "Desktop viewport matrix runs on desktop-chromium");

    const errors: Error[] = [];
    page.on("pageerror", (err) => errors.push(err));
    await stubExternal(page);
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.goto("/");

    const tag = `${vp.width}x${vp.height}`;

    // Verify sidebar geometry in default state AND toggled state
    await expectSidebarGeometry(page, `${tag} default sidebar`, vp.expectCollapsed);
    const toggleBtn = page.getByRole("button", { name: vp.expectCollapsed ? "Expand sidebar" : "Collapse sidebar" });
    await toggleBtn.click();
    await expectSidebarGeometry(page, `${tag} toggled sidebar`, !vp.expectCollapsed);
    await page.getByRole("button", { name: vp.expectCollapsed ? "Collapse sidebar" : "Expand sidebar" }).click();
    await expectSidebarGeometry(page, `${tag} restored sidebar`, vp.expectCollapsed);

    const nav = page.getByRole("navigation");

    // 1. Dashboard
    await expect(page.getByText("Net Worth & Cash Flow")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Dashboard`);
    await expectKpiCardsContained(page, `${tag} Dashboard`);
    await expectCardContainment(page, `${tag} Dashboard`);

    // 2. Budget
    await nav.getByRole("link", { name: "Budget", exact: true }).click();
    await expect(page.locator("[data-budget-table-card]")).toBeVisible();
    await expect(page.getByRole("button", { name: /Move Money/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Auto-Assign/i })).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Budget`);
    await expectCardContainment(page, `${tag} Budget`);

    const budgetMetrics = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      const tableCard = document.querySelector("[data-budget-table-card]")!;
      const targetHeader = Array.from(tableCard.querySelectorAll("th")).find((th) =>
        th.textContent?.toLowerCase().includes("target"),
      );
      const scrollWrap = tableCard.querySelector("table")?.parentElement;
      return {
        mainWidth: main.getBoundingClientRect().width,
        tableCardWidth: tableCard.getBoundingClientRect().width,
        hasTargetHeader: Boolean(targetHeader),
        scrollWrapOverflowX: scrollWrap ? window.getComputedStyle(scrollWrap).overflowX : "",
      };
    });
    expect(budgetMetrics.tableCardWidth, `${tag} Budget: no phantom right column`).toBeGreaterThanOrEqual(
      budgetMetrics.mainWidth - 64,
    );
    expect(budgetMetrics.hasTargetHeader, `${tag} Budget: Target Progress header present`).toBe(true);
    expect(["auto", "scroll"]).toContain(budgetMetrics.scrollWrapOverflowX);

    // 3. Transactions (toolbar integrity + full width)
    await nav.getByRole("link", { name: "Transactions", exact: true }).click();
    await expect(page.getByPlaceholder("Filter transactions…")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Transactions`);
    await expectCardContainment(page, `${tag} Transactions`);

    const densityWrapper = page.locator("[data-density-toggle]");
    const compactBtn = densityWrapper.getByRole("button", { name: "Compact", exact: true });
    const comfortBtn = densityWrapper.getByRole("button", { name: "Comfort", exact: true });
    const [wrapperRect, compactRect, comfortRect] = await Promise.all([
      densityWrapper.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      }),
      compactBtn.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      }),
      comfortBtn.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      }),
    ]);
    expect(rectsIntersect(compactRect, comfortRect), `${tag}: Compact/Comfort overlap`).toBe(false);
    expect(compactRect.left, `${tag}: Compact left`).toBeGreaterThanOrEqual(wrapperRect.left - 1);
    expect(compactRect.right, `${tag}: Compact right`).toBeLessThanOrEqual(wrapperRect.right + 1);
    expect(comfortRect.left, `${tag}: Comfort left`).toBeGreaterThanOrEqual(wrapperRect.left - 1);
    expect(comfortRect.right, `${tag}: Comfort right`).toBeLessThanOrEqual(wrapperRect.right + 1);
    expect(compactRect.scrollWidth, `${tag}: Compact clip`).toBeLessThanOrEqual(compactRect.clientWidth + 1);
    expect(comfortRect.scrollWidth, `${tag}: Comfort clip`).toBeLessThanOrEqual(comfortRect.clientWidth + 1);

    // 4. Accounts
    await nav.getByRole("link", { name: "Accounts", exact: true }).click();
    await expect(page.getByText("Account Inspector & Reconciliation")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Accounts`);
    await expectCardContainment(page, `${tag} Accounts`);

    // 5. Recurring
    await nav.getByRole("link", { name: "Recurring", exact: true }).click();
    await expect(page.getByText("Total Monthly Bills")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Recurring`);
    await expectCardContainment(page, `${tag} Recurring`);

    // 6. Investments
    await nav.getByRole("link", { name: "Investments", exact: true }).click();
    await expect(page.getByText("Total Portfolio Value")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Investments`);
    await expectKpiCardsContained(page, `${tag} Investments`);
    await expectCardContainment(page, `${tag} Investments`);

    // 7. Net Worth
    await nav.getByRole("link", { name: "Net Worth", exact: true }).click();
    await expect(page.getByRole("button", { name: /Take Snapshot/i })).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Net Worth`);
    await expectKpiCardsContained(page, `${tag} Net Worth`);
    await expectCardContainment(page, `${tag} Net Worth`);

    // 8. Debt Planner
    await nav.getByRole("link", { name: "Debt Planner", exact: true }).click();
    await expect(page.getByText("Payoff Projection")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Debt Planner`);
    await expectKpiCardsContained(page, `${tag} Debt Planner`);
    await expectCardContainment(page, `${tag} Debt Planner`);

    // 9. Statistics
    await nav.getByRole("link", { name: "Statistics", exact: true }).click();
    await expect(page.getByText("Income vs. Expense — 6 Months")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Statistics`);
    await expectCardContainment(page, `${tag} Statistics`);

    // 10. Health Check-up
    await nav.getByRole("link", { name: "Health Check-up", exact: true }).click();
    await expect(page.getByText("Financial Health Check-up")).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Health`);
    await expectCardContainment(page, `${tag} Health`);

    // 11. Smart Import
    await nav.getByRole("link", { name: "Smart Import", exact: true }).click();
    await expect(page.getByRole("tablist", { name: "Import source" })).toBeVisible();
    await expectNoHorizontalOverflow(page, `${tag} Smart Import`);
    await expectCardContainment(page, `${tag} Smart Import`);

    // 12. Settings (sub-nav containment + all 5 tabs)
    await nav.getByRole("link", { name: "Settings", exact: true }).click();
    const subnav = page.locator("[data-settings-subnav]");
    await expect(subnav).toBeVisible();

    const subnavIssues = await subnav.evaluate((el) => {
      const navRect = el.getBoundingClientRect();
      const issues: string[] = [];
      for (const btn of Array.from(el.querySelectorAll<HTMLButtonElement>("button"))) {
        const r = btn.getBoundingClientRect();
        const label = btn.textContent?.trim() ?? "";
        if (r.left < navRect.left - 1) issues.push(`${label} overflows left`);
        if (r.right > navRect.right + 1) issues.push(`${label} overflows right (${r.right} > ${navRect.right})`);
        if (btn.scrollWidth > btn.clientWidth + 1) issues.push(`${label} clips text`);
      }
      return issues;
    });
    expect(subnavIssues, `${tag} Settings sub-nav`).toEqual([]);

    for (const tabLabel of SETTINGS_TABS) {
      await subnav.getByRole("button", { name: tabLabel, exact: true }).click();
      await expectNoHorizontalOverflow(page, `${tag} Settings/${tabLabel}`);
      await expectCardContainment(page, `${tag} Settings/${tabLabel}`);
    }

    // Sync & Backup specific checks: badge containment + pinned sidebar & single scrollbar
    await subnav.getByRole("button", { name: "Sync & Backup", exact: true }).click();
    await expect(page.getByText("Multi-Provider Encrypted Sync", { exact: true })).toBeVisible();
    await expectRecommendedBadgeContained(page, `${tag} Settings/Sync & Backup`);

    const localDeltaHeading = page.getByText("Local Delta Transfer");
    await localDeltaHeading.scrollIntoViewIfNeeded();
    await expect(localDeltaHeading).toBeVisible();

    const scrollMetrics = await page.evaluate(() => {
      const aside = document.querySelector("aside");
      const asideRect = aside ? aside.getBoundingClientRect() : null;
      return {
        docScrollTop: document.documentElement.scrollTop,
        bodyScrollTop: document.body.scrollTop,
        viewportHeight: window.innerHeight,
        sidebarTop: asideRect?.top ?? -1,
        sidebarBottom: asideRect?.bottom ?? -1,
      };
    });

    expect(scrollMetrics.docScrollTop, `${tag}: documentElement must not scroll`).toBe(0);
    expect(scrollMetrics.bodyScrollTop, `${tag}: body must not scroll`).toBe(0);
    expect(scrollMetrics.sidebarTop, `${tag}: sidebar pinned top`).toBeGreaterThanOrEqual(0);
    expect(scrollMetrics.sidebarBottom, `${tag}: sidebar pinned bottom`).toBeGreaterThanOrEqual(
      scrollMetrics.viewportHeight - 2,
    );

    expect(errors).toEqual([]);
  });
}

test("mobile responsive layout holds across views, scrolls cleanly, and keeps sync badges contained", async ({ page }) => {
  test.skip(!isMobile(), "Mobile layout test runs on mobile-chromium");

  const errors: Error[] = [];
  page.on("pageerror", (err) => errors.push(err));
  await stubExternal(page);
  await page.goto("/");

  // Verify Stage 5B full-bleed mobile shell, viewport-fit=cover, and safe-area CSS vars
  const mobileShellMeta = await page.evaluate(() => {
    const viewport = document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "";
    const shell = document.querySelector<HTMLElement>('[data-mobile-shell="true"]');
    const shellWidth = shell ? Math.round(shell.getBoundingClientRect().width) : 0;
    const rootStyle = getComputedStyle(document.documentElement);
    return {
      viewport,
      shellWidth,
      viewportWidth: window.innerWidth,
      safeTop: rootStyle.getPropertyValue("--safe-area-top").trim(),
      safeBottom: rootStyle.getPropertyValue("--safe-area-bottom").trim(),
    };
  });
  expect(mobileShellMeta.viewport).toContain("viewport-fit=cover");
  expect(mobileShellMeta.shellWidth).toBe(mobileShellMeta.viewportWidth);
  expect(mobileShellMeta.safeTop).not.toBe("");
  expect(mobileShellMeta.safeBottom).not.toBe("");

  await expectNoHorizontalOverflow(page, "mobile Dashboard");
  await expectCardContainment(page, "mobile Dashboard");

  await page.getByRole("button", { name: "History", exact: true }).click();
  await expectNoHorizontalOverflow(page, "mobile History");
  await expectCardContainment(page, "mobile History");

  await page.getByRole("button", { name: "Stats", exact: true }).click();
  await expectNoHorizontalOverflow(page, "mobile Stats");
  await expectCardContainment(page, "mobile Stats");

  await page.getByRole("button", { name: "Invest", exact: true }).click();
  await expectNoHorizontalOverflow(page, "mobile Invest");
  await expectCardContainment(page, "mobile Invest");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText("Multi-Provider Encrypted Sync", { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page, "mobile Settings");
  await expectCardContainment(page, "mobile Settings");
  await expectRecommendedBadgeContained(page, "mobile Settings");

  // Verify mobile <main> scrolls cleanly to the bottom while documentElement stays locked
  const scrollResult = await page.evaluate(() => {
    const main = document.querySelector("main");
    if (!main) return { scrollable: false, scrolledTop: 0, docScrollTop: -1 };
    const scrollable = main.scrollHeight > main.clientHeight;
    main.scrollTop = main.scrollHeight;
    return {
      scrollable,
      scrolledTop: main.scrollTop,
      docScrollTop: document.documentElement.scrollTop,
    };
  });
  expect(scrollResult.scrollable, "mobile Settings main should be scrollable").toBe(true);
  expect(scrollResult.scrolledTop, "mobile Settings main should scroll downward").toBeGreaterThan(0);
  expect(scrollResult.docScrollTop, "mobile documentElement must stay at 0").toBe(0);

  expect(errors).toEqual([]);
});
