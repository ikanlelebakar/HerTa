import type { PluginBundle } from "./types";

/**
 * 4 self-contained, production-valid reference PluginBundles covering every
 * v1 capability: theme, importer, market_feed, connector, and layout/widget.
 */

export const REFERENCE_WARM_PAPER_THEME: PluginBundle = {
  formatVersion: 1,
  manifest: {
    manifestVersion: 1,
    id: "herta.ref.warm-paper-theme",
    name: "Warm Paper Monochrome",
    version: "1.0.0",
    author: "HerTa Reference",
    description: "Soft warm-paper light surfaces and deep charcoal dark surfaces with 12px rounded cards.",
    capabilities: ["theme"],
    permissions: {
      readScopes: [],
      networkDomains: [],
    },
  },
  theme: {
    id: "warm-paper",
    name: "Warm Paper Monochrome",
    light: {
      background: "#faf8f5",
      foreground: "#1c1917",
      card: "#ffffff",
      muted: "#f2eee8",
      "muted-foreground": "#78716c",
      primary: "#1c1917",
      "primary-foreground": "#faf8f5",
      secondary: "#ece6dc",
      border: "#e2dad0",
      ring: "#1c1917",
      "chart-1": "#1c1917",
      "chart-2": "#57534e",
      "chart-3": "#a8a29e",
      "chart-4": "#d6d3d1",
      "chart-5": "#e7e5e4",
      radius: "12px",
    },
    dark: {
      background: "#121110",
      foreground: "#f5f2ed",
      card: "#191715",
      muted: "#24211e",
      "muted-foreground": "#a8a29e",
      primary: "#f5f2ed",
      "primary-foreground": "#121110",
      secondary: "#292524",
      border: "#2e2a26",
      ring: "#d6d3d1",
      "chart-1": "#f5f2ed",
      "chart-2": "#a8a29e",
      "chart-3": "#78716c",
      "chart-4": "#44403c",
      "chart-5": "#292524",
      radius: "12px",
    },
  },
};

export const REFERENCE_EWALLET_IMPORTER: PluginBundle = {
  formatVersion: 1,
  manifest: {
    manifestVersion: 1,
    id: "herta.ref.ewallet-importer",
    name: "E-Wallet Pipe Statement Importer",
    version: "1.0.0",
    author: "HerTa Reference",
    description: "Parses pipe- or semicolon-delimited statements (DATE|MERCHANT|AMOUNT|REF) into Smart Import Preview.",
    capabilities: ["importer"],
    permissions: {
      readScopes: [],
      networkDomains: [],
    },
  },
  workerCode: `
register({
  importer: async function (req) {
    var content = typeof req && typeof req.content === "string" ? req.content : "";
    var lines = content.split(/\\r?\\n/);
    var rows = [];
    var warnings = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var sep = line.indexOf("|") >= 0 ? "|" : ";";
      var parts = line.split(sep).map(function (p) { return p.trim(); });
      if (parts.length < 3) {
        warnings.push("Skipped line " + (i + 1) + ": fewer than 3 columns");
        continue;
      }
      if (/^date$/i.test(parts[0])) continue;
      var date = parts[0];
      var description = parts[1];
      var amount = Number(parts[2].replace(/,/g, ""));
      if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(date) || !description || !Number.isFinite(amount)) {
        warnings.push("Skipped line " + (i + 1) + ": invalid date or amount");
        continue;
      }
      var row = {
        date: date,
        description: description,
        signedMinorAmount: Math.round(amount)
      };
      if (parts[3]) row.reference = parts[3];
      rows.push(row);
    }
    return { rows: rows, warnings: warnings };
  }
});
`.trim(),
};

export const REFERENCE_CUSTOM_FX_FEED: PluginBundle = {
  formatVersion: 1,
  manifest: {
    manifestVersion: 1,
    id: "herta.ref.custom-fx-feed",
    name: "Frankfurter Custom FX Feed",
    version: "1.0.0",
    author: "HerTa Reference",
    description: "Fetches live FX rates from api.frankfurter.app via the sandboxed Host Bridge.",
    capabilities: ["market_feed"],
    permissions: {
      readScopes: [],
      networkDomains: ["api.frankfurter.app"],
      secrets: [
        {
          key: "api_key",
          label: "Optional Custom Header Key",
          description: "Optional key demonstrating device-local secret injection (not required by Frankfurter).",
          required: false,
        },
      ],
    },
  },
  workerCode: `
register({
  market_feed: async function (req, ctx) {
    if (!req || req.domain !== "FX" || !Array.isArray(req.requests) || req.requests.length === 0) {
      return { quotes: [] };
    }
    var base = req.baseCurrency || "IDR";
    var quotes = [];
    var optKey = await ctx.getSecret("api_key");
    var headers = optKey ? { "X-Plugin-Key": optKey } : undefined;
    for (var i = 0; i < req.requests.length; i++) {
      var item = req.requests[i];
      if (!item || !item.symbol || item.symbol === base) continue;
      var url = "https://api.frankfurter.app/latest?from=" + encodeURIComponent(item.symbol) + "&to=" + encodeURIComponent(base);
      var res = await ctx.httpFetch({ url: url, method: "GET", headers: headers });
      if (!res || !res.ok) continue;
      var parsed = JSON.parse(res.body);
      var rate = parsed && parsed.rates ? Number(parsed.rates[base]) : 0;
      if (Number.isFinite(rate) && rate > 0) {
        quotes.push({
          key: item.key,
          symbol: item.symbol,
          assetClass: item.assetClass || "FIAT",
          quoteCurrency: base,
          price: rate,
          priceInBase: rate,
          fetchedAt: new Date().toISOString()
        });
      }
    }
    return { quotes: quotes };
  }
});
`.trim(),
};

export const REFERENCE_WEBHOOK_CONNECTOR: PluginBundle = {
  formatVersion: 1,
  manifest: {
    manifestVersion: 1,
    id: "herta.ref.webhook-connector",
    name: "Webhook Summary & Pulse Widget",
    version: "1.0.0",
    author: "HerTa Reference",
    description: "Pushes scoped net-worth summaries to httpbin.org, pulls sample import drafts, and provides a Net Worth Pulse widget.",
    capabilities: ["connector", "layout"],
    permissions: {
      readScopes: ["net_worth:read", "budgets:read"],
      networkDomains: ["httpbin.org"],
      secrets: [
        {
          key: "webhook_token",
          label: "Webhook Bearer Token",
          description: "Optional bearer token sent in Authorization header when pushing summaries.",
          required: false,
        },
      ],
    },
  },
  layout: {
    id: "pulse-layout",
    name: "Pulse Overview Preset",
    description: "Adds the Net Worth Pulse widget to the aside column.",
    desktop: [
      { id: "kpi_summary", visible: true, span: "full", column: "main" },
      { id: "net_worth_chart", visible: true, span: "full", column: "main" },
      { id: "recent_transactions", visible: true, span: "full", column: "main" },
      { id: "plugin:herta.ref.webhook-connector:net_worth_pulse", visible: true, span: "half", column: "aside" },
      { id: "envelope_highlights", visible: true, span: "half", column: "aside" },
      { id: "asset_allocation", visible: true, span: "half", column: "aside" },
      { id: "upcoming_bills", visible: true, span: "half", column: "aside" },
    ],
    mobile: [
      { id: "kpi_summary", visible: true, span: "full" },
      { id: "plugin:herta.ref.webhook-connector:net_worth_pulse", visible: true, span: "full" },
      { id: "envelope_highlights", visible: true, span: "full" },
      { id: "recent_transactions", visible: true, span: "full" },
      { id: "health_score", visible: true, span: "full" },
    ],
    widgets: [
      {
        id: "net_worth_pulse",
        title: "Net Worth Pulse",
        description: "Scoped summary of net worth and ready-to-assign cash.",
        defaultSpan: "half",
        defaultColumn: "aside",
      },
    ],
  },
  workerCode: `
register({
  connector: async function (req, ctx) {
    var action = req && req.action ? req.action : "test";
    var slice = (req && req.snapshotSlice) || {};
    var netWorth = slice.netWorth && typeof slice.netWorth.net === "number" ? slice.netWorth.net : 0;
    var rta = slice.budgets && typeof slice.budgets.readyToAssign === "number" ? slice.budgets.readyToAssign : 0;

    if (action === "test") {
      return {
        ok: true,
        summary: "Connector ready (scopes: " + Object.keys(slice).join(", ") + ")",
        metadata: { netWorth: netWorth, readyToAssign: rta }
      };
    }

    if (action === "pull") {
      return {
        ok: true,
        summary: "Pulled 2 draft rows into Smart Import Preview.",
        proposedImportRows: [
          {
            date: "2026-12-18",
            description: "Webhook Pull — Cloud Storage",
            signedMinorAmount: -49000,
            reference: "WH-001"
          },
          {
            date: "2026-12-19",
            description: "Webhook Pull — Cashback Rebate",
            signedMinorAmount: 15000,
            reference: "WH-002"
          }
        ]
      };
    }

    if (action === "push") {
      var token = await ctx.getSecret("webhook_token");
      var headers = { "Content-Type": "application/json" };
      if (token) headers["Authorization"] = "Bearer " + token;
      var res = await ctx.httpFetch({
        url: "https://httpbin.org/post",
        method: "POST",
        headers: headers,
        body: JSON.stringify({ netWorth: netWorth, readyToAssign: rta, sentAt: new Date().toISOString() })
      });
      return {
        ok: Boolean(res && res.ok),
        summary: res && res.ok ? "Summary pushed to httpbin.org (HTTP " + res.status + ")" : "Push failed (HTTP " + (res ? res.status : 0) + ")",
        externalUrl: "https://httpbin.org/post",
        metadata: { status: res ? res.status : 0 }
      };
    }

    return { ok: false, summary: "Unsupported connector action: " + action };
  },
  widget: async function (payload) {
    var slice = (payload && payload.snapshotSlice) || {};
    var net = slice.netWorth && typeof slice.netWorth.net === "number" ? slice.netWorth.net : 0;
    var rta = slice.budgets && typeof slice.budgets.readyToAssign === "number" ? slice.budgets.readyToAssign : 0;
    var pct = net > 0 ? Math.min(100, Math.max(0, Math.round((rta / net) * 100))) : 0;
    return {
      title: "Net Worth Pulse",
      subtitle: "Scoped net worth & ready-to-assign liquidity",
      kind: "progress",
      value: String(net),
      delta: pct + "% unassigned",
      items: [
        {
          label: "Ready to Assign / Net Worth",
          value: String(rta),
          progressPct: pct
        }
      ],
      footerNote: "Computed in sandbox from net_worth:read + budgets:read"
    };
  }
});
`.trim(),
};

export const REFERENCE_PLUGINS: readonly PluginBundle[] = [
  REFERENCE_WARM_PAPER_THEME,
  REFERENCE_EWALLET_IMPORTER,
  REFERENCE_CUSTOM_FX_FEED,
  REFERENCE_WEBHOOK_CONNECTOR,
];
