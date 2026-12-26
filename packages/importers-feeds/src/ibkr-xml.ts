import type { AssetClass, CurrencyCode } from "@herta/core-engine";

export type IbkrFlexErrorCode =
  | "INVALID_TOKEN"
  | "INVALID_QUERY"
  | "GENERATION_TIMEOUT"
  | "RATE_LIMITED"
  | "OFFLINE_OR_CORS"
  | "MALFORMED_XML";

export class IbkrFlexError extends Error {
  readonly code: IbkrFlexErrorCode;
  readonly ibkrCode?: string;
  readonly status?: number;

  constructor(
    code: IbkrFlexErrorCode,
    message: string,
    options?: { ibkrCode?: string; status?: number; token?: string },
  ) {
    super(redactFlexSecret(message, options?.token));
    this.name = "IbkrFlexError";
    this.code = code;
    this.ibkrCode = options?.ibkrCode;
    this.status = options?.status;
  }
}

/** Strip raw/encoded Flex tokens and any `t=<value>` query params from diagnostics. */
export function redactFlexSecret(input: string, token?: string): string {
  let out = input.replace(/([?&]t=)[^&\s"'<>]+/gi, "$1[REDACTED]");
  if (token && token.trim()) {
    const raw = token.trim();
    const encoded = encodeURIComponent(raw);
    out = out.split(raw).join("[REDACTED]");
    if (encoded !== raw) out = out.split(encoded).join("[REDACTED]");
  }
  return out;
}

export interface XmlNode {
  tag: string;
  attributes: Record<string, string>;
  text: string;
  children: XmlNode[];
}

export type XmlParseResult =
  | { ok: true; root: XmlNode }
  | { ok: false; error: string; offset: number };

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? match;
  });
}

function isNameChar(ch: string): boolean {
  return /[A-Za-z0-9_.:-]/.test(ch);
}

/** Lightweight, zero-dependency, XXE-safe pure-TS XML parser for IBKR Flex payloads. */
export function parseXml(source: string): XmlParseResult {
  const text = source.replace(/^\uFEFF/, "");
  const len = text.length;
  let i = 0;

  const skipWs = () => {
    while (i < len && /\s/.test(text[i])) i++;
  };

  const skipIgnorable = (): string | null => {
    while (i < len) {
      skipWs();
      if (text.startsWith("<?", i)) {
        const end = text.indexOf("?>", i + 2);
        if (end < 0) return "Unclosed XML processing instruction.";
        i = end + 2;
        continue;
      }
      if (text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i + 4);
        if (end < 0) return "Unclosed XML comment.";
        i = end + 3;
        continue;
      }
      if (text.startsWith("<!DOCTYPE", i)) {
        const end = text.indexOf(">", i + 9);
        if (end < 0) return "Unclosed DOCTYPE declaration.";
        i = end + 1;
        continue;
      }
      break;
    }
    return null;
  };

  const readName = (): string => {
    const start = i;
    while (i < len && isNameChar(text[i])) i++;
    return text.slice(start, i);
  };

  const preErr = skipIgnorable();
  if (preErr) return { ok: false, error: preErr, offset: i };
  if (i >= len || text[i] !== "<") {
    return { ok: false, error: "Expected XML root element.", offset: i };
  }

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;

  while (i < len) {
    if (text[i] === "<") {
      if (text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i + 4);
        if (end < 0) return { ok: false, error: "Unclosed XML comment.", offset: i };
        i = end + 3;
        continue;
      }
      if (text.startsWith("<![CDATA[", i)) {
        const end = text.indexOf("]]>", i + 9);
        if (end < 0) return { ok: false, error: "Unclosed CDATA section.", offset: i };
        if (stack.length > 0) stack[stack.length - 1].text += text.slice(i + 9, end);
        i = end + 3;
        continue;
      }
      if (text.startsWith("<?", i)) {
        const end = text.indexOf("?>", i + 2);
        if (end < 0) return { ok: false, error: "Unclosed XML processing instruction.", offset: i };
        i = end + 2;
        continue;
      }
      if (text.startsWith("</", i)) {
        i += 2;
        const closeTag = readName();
        skipWs();
        if (text[i] !== ">") return { ok: false, error: `Malformed closing tag </${closeTag}>.`, offset: i };
        i++;
        const open = stack.pop();
        if (!open || open.tag !== closeTag) {
          return {
            ok: false,
            error: `Mismatched closing tag </${closeTag}> (expected </${open?.tag ?? "none"}>).`,
            offset: i,
          };
        }
        if (stack.length === 0) {
          const postErr = skipIgnorable();
          if (postErr) return { ok: false, error: postErr, offset: i };
          if (i < len) return { ok: false, error: "Unexpected content after XML root element.", offset: i };
        }
        continue;
      }

      // Opening tag
      i += 1;
      const tag = readName();
      if (!tag) return { ok: false, error: "Expected tag name after '<'.", offset: i };
      const attributes: Record<string, string> = {};

      while (i < len) {
        skipWs();
        if (text.startsWith("/>", i) || text[i] === ">") break;
        const attrName = readName();
        if (!attrName) return { ok: false, error: `Invalid attribute in <${tag}>.`, offset: i };
        skipWs();
        if (text[i] !== "=") return { ok: false, error: `Expected '=' after attribute ${attrName} in <${tag}>.`, offset: i };
        i++;
        skipWs();
        const quote = text[i];
        if (quote !== '"' && quote !== "'") {
          return { ok: false, error: `Expected quoted value for ${attrName} in <${tag}>.`, offset: i };
        }
        i++;
        const valStart = i;
        while (i < len && text[i] !== quote) i++;
        if (i >= len) return { ok: false, error: `Unclosed attribute value for ${attrName} in <${tag}>.`, offset: valStart };
        attributes[attrName] = decodeEntities(text.slice(valStart, i));
        i++;
      }

      if (i >= len) return { ok: false, error: `Unclosed tag <${tag}>.`, offset: i };

      const selfClosing = text.startsWith("/>", i);
      i += selfClosing ? 2 : 1;

      const node: XmlNode = { tag, attributes, text: "", children: [] };
      if (stack.length > 0) {
        stack[stack.length - 1].children.push(node);
      } else {
        if (root) return { ok: false, error: "Multiple XML root elements.", offset: i };
        root = node;
      }
      if (!selfClosing) {
        stack.push(node);
      } else if (stack.length === 0) {
        const postErr = skipIgnorable();
        if (postErr) return { ok: false, error: postErr, offset: i };
        if (i < len) return { ok: false, error: "Unexpected content after XML root element.", offset: i };
      }
    } else {
      const next = text.indexOf("<", i);
      const chunk = next < 0 ? text.slice(i) : text.slice(i, next);
      if (stack.length > 0) {
        stack[stack.length - 1].text += decodeEntities(chunk);
      } else if (chunk.trim()) {
        return { ok: false, error: "Unexpected text outside XML root element.", offset: i };
      }
      i = next < 0 ? len : next;
    }
  }

  if (stack.length > 0) {
    return { ok: false, error: `Unclosed XML element <${stack[stack.length - 1].tag}>.`, offset: len };
  }
  if (!root) return { ok: false, error: "Empty XML document.", offset: 0 };
  return { ok: true, root };
}

export interface IbkrSendResponse {
  status: string;
  referenceCode?: string;
  url?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface IbkrStatementMeta {
  accountId: string;
  fromDate: string;
  toDate: string;
  whenGenerated: string;
  baseCurrency: CurrencyCode;
}

export interface IbkrTradeRecord {
  tradeID: string;
  ibExecID: string;
  symbol: string;
  description: string;
  assetCategory: string;
  assetClass: AssetClass;
  buySell: "BUY" | "SELL";
  isDrip: boolean;
  /** Always positive quantity (abs of IBKR signed quantity). */
  quantity: number;
  /** Signed raw trade price in entry currency major units. */
  tradePrice: number;
  /** Always non-negative commission in entry currency major units. */
  ibCommission: number;
  ibCommissionCurrency: CurrencyCode;
  currency: CurrencyCode;
  fxRateToBase: number;
  tradeDate: string;
  dateTime: string;
  exchange: string;
  notes: string;
  transactionType: string;
  accountId: string;
  statementBaseCurrency: CurrencyCode;
}

export type IbkrCashKind =
  | "DIVIDEND"
  | "PAYMENT_IN_LIEU"
  | "WITHHOLDING_TAX"
  | "DEPOSIT"
  | "WITHDRAWAL"
  | "INTEREST_RECEIVED"
  | "INTEREST_PAID"
  | "FEE"
  | "DIVIDEND_REINVESTMENT"
  | "OTHER";

export interface IbkrCashRecord {
  transactionID: string;
  type: string;
  kind: IbkrCashKind;
  symbol: string;
  description: string;
  /** Signed major-unit amount in `currency` (+ inflow, - outflow). */
  amount: number;
  currency: CurrencyCode;
  fxRateToBase: number;
  date: string;
  dateTime: string;
  actionID: string;
  assetCategory: string;
  accountId: string;
  statementBaseCurrency: CurrencyCode;
  /** Optional quantity/price when DRIP is represented on a CashTransaction. */
  quantity?: number;
  tradePrice?: number;
}

/** Read-only reconciliation snapshot from `<OpenPositions>`; never mutates ledger. */
export interface IbkrOpenPosition {
  symbol: string;
  description: string;
  assetCategory: string;
  assetClass: AssetClass;
  position: number;
  markPrice: number;
  positionValue: number;
  costBasisPrice: number;
  costBasisMoney: number;
  fifoPnlUnrealized: number;
  currency: CurrencyCode;
  fxRateToBase: number;
  reportDate: string;
  listingExchange: string;
  accountId: string;
}

export interface ParsedFlexStatement {
  queryName: string;
  statements: IbkrStatementMeta[];
  trades: IbkrTradeRecord[];
  cashTransactions: IbkrCashRecord[];
  openPositions: IbkrOpenPosition[];
  warnings: string[];
}

function childText(node: XmlNode, tag: string): string | undefined {
  const child = node.children.find((c) => c.tag === tag);
  return child ? child.text.trim() : undefined;
}

function num(raw: string | undefined, fallback = 0): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw.trim().replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function normalizeIbkrDate(raw: string | undefined): string {
  if (!raw) return "";
  const text = raw.trim();
  const compact = /^(\d{4})(\d{2})(\d{2})/.exec(text);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  return text.slice(0, 10);
}

export function normalizeIbkrDateTime(raw: string | undefined, fallbackDate: string): string {
  if (!raw || !raw.trim()) return `${fallbackDate}T00:00:00`;
  const text = raw.trim();
  const compact = /^(\d{4})(\d{2})(\d{2})[;,\s]+(\d{2})(\d{2})(\d{2})/.exec(text);
  if (compact) {
    return `${compact[1]}-${compact[2]}-${compact[3]}T${compact[4]}:${compact[5]}:${compact[6]}`;
  }
  const iso = /^(\d{4}-\d{2}-\d{2})[;,\sT]+(\d{2}:\d{2}:\d{2})/.exec(text);
  if (iso) return `${iso[1]}T${iso[2]}`;
  return `${normalizeIbkrDate(text) || fallbackDate}T00:00:00`;
}

export function mapIbkrAssetClass(assetCategory: string, exchange: string, symbol: string, currency: CurrencyCode): AssetClass {
  const cat = assetCategory.trim().toUpperCase();
  const ex = exchange.trim().toUpperCase();
  if (cat === "FUND") return "MUTUAL_FUND";
  if (cat === "CRYPTO") return "CRYPTO";
  if (cat === "CMDTY") return "GOLD";
  if (cat === "BOND") return "BOND";
  if (ex === "IDX" || symbol.toUpperCase().endsWith(".JK") || currency.toUpperCase() === "IDR") {
    return "IDX_STOCK";
  }
  return "US_STOCK";
}

export function mapIbkrErrorCode(ibkrCode: string | undefined): IbkrFlexErrorCode {
  switch (ibkrCode?.trim()) {
    case "1005":
    case "1006":
    case "1012":
    case "1013":
    case "1014":
    case "1015":
      return "INVALID_TOKEN";
    case "1003":
    case "1004":
    case "1010":
    case "1011":
    case "1020":
    case "1021":
      return "INVALID_QUERY";
    case "1018":
      return "RATE_LIMITED";
    case "1019":
      return "GENERATION_TIMEOUT";
    default:
      return "MALFORMED_XML";
  }
}

export function parseFlexSendResponse(xml: string, token?: string): IbkrSendResponse {
  const parsed = parseXml(xml);
  if (!parsed.ok) {
    throw new IbkrFlexError("MALFORMED_XML", `Malformed IBKR Flex response XML: ${parsed.error}`, { token });
  }
  const { root } = parsed;
  if (root.tag !== "FlexStatementResponse") {
    throw new IbkrFlexError("MALFORMED_XML", `Unexpected root element <${root.tag}>; expected <FlexStatementResponse>.`, { token });
  }
  return {
    status: childText(root, "Status") ?? "",
    referenceCode: childText(root, "ReferenceCode"),
    url: childText(root, "Url"),
    errorCode: childText(root, "ErrorCode"),
    errorMessage: childText(root, "ErrorMessage"),
  };
}

function isDripTrade(attrs: Record<string, string>): boolean {
  const notes = (attrs.notes ?? attrs.code ?? "").toUpperCase();
  const noteTokens = notes.split(/[;,\s]+/).filter(Boolean);
  if (noteTokens.includes("RI") || noteTokens.includes("DRIP")) return true;
  const txType = (attrs.transactionType ?? "").toUpperCase();
  if (txType.includes("REINVEST") || txType.includes("DRIP") || txType === "DIVIDEND_UNIT") return true;
  return false;
}

function classifyCashType(type: string, amount: number): IbkrCashKind {
  const normalized = type.trim().toLowerCase();
  if (normalized.includes("reinvest") || normalized.includes("drip")) return "DIVIDEND_REINVESTMENT";
  if (normalized.includes("payment in lieu")) return "PAYMENT_IN_LIEU";
  if (normalized.includes("withholding") || normalized.includes("tax")) return "WITHHOLDING_TAX";
  if (normalized.includes("dividend")) return "DIVIDEND";
  if (normalized.includes("deposit") || normalized.includes("withdrawal")) {
    return amount >= 0 ? "DEPOSIT" : "WITHDRAWAL";
  }
  if (normalized.includes("interest")) {
    if (normalized.includes("paid") || amount < 0) return "INTEREST_PAID";
    return "INTEREST_RECEIVED";
  }
  if (normalized.includes("fee") || normalized.includes("commission")) return "FEE";
  return "OTHER";
}

function collectNodes(node: XmlNode, tag: string, out: XmlNode[] = []): XmlNode[] {
  if (node.tag === tag) out.push(node);
  for (const child of node.children) collectNodes(child, tag, out);
  return out;
}

/** Parse a FlexQueryResponse XML payload into typed Trades, CashTransactions, and read-only OpenPositions. */
export function parseFlexStatementXml(xml: string, token?: string): ParsedFlexStatement {
  const parsed = parseXml(xml);
  if (!parsed.ok) {
    throw new IbkrFlexError("MALFORMED_XML", `Malformed IBKR Flex XML: ${parsed.error}`, { token });
  }
  const { root } = parsed;

  if (root.tag === "FlexStatementResponse") {
    const errorCode = childText(root, "ErrorCode");
    const errorMessage = childText(root, "ErrorMessage") ?? "IBKR Flex returned an error response.";
    throw new IbkrFlexError(mapIbkrErrorCode(errorCode), errorMessage, { ibkrCode: errorCode, token });
  }

  if (root.tag !== "FlexQueryResponse") {
    throw new IbkrFlexError(
      "MALFORMED_XML",
      `Unexpected root element <${root.tag}>; expected <FlexQueryResponse>.`,
      { token },
    );
  }

  const flexErrorCode = childText(root, "ErrorCode");
  if (flexErrorCode) {
    const msg = childText(root, "ErrorMessage") ?? `IBKR Flex error ${flexErrorCode}`;
    throw new IbkrFlexError(mapIbkrErrorCode(flexErrorCode), msg, { ibkrCode: flexErrorCode, token });
  }

  const statementNodes = collectNodes(root, "FlexStatement");
  const warnings: string[] = [];
  if (statementNodes.length === 0) {
    warnings.push("No FlexStatement sections found in FlexQueryResponse.");
  }

  const statements: IbkrStatementMeta[] = [];
  const trades: IbkrTradeRecord[] = [];
  const cashTransactions: IbkrCashRecord[] = [];
  const openPositions: IbkrOpenPosition[] = [];

  for (const stmt of statementNodes) {
    const accountInfo = stmt.children.find((c) => c.tag === "AccountInformation");
    const accountId = stmt.attributes.accountId ?? accountInfo?.attributes.accountId ?? "";
    const baseCurrency = (
      stmt.attributes.currency
      ?? accountInfo?.attributes.currency
      ?? "USD"
    ).trim().toUpperCase();

    statements.push({
      accountId,
      fromDate: normalizeIbkrDate(stmt.attributes.fromDate),
      toDate: normalizeIbkrDate(stmt.attributes.toDate),
      whenGenerated: stmt.attributes.whenGenerated ?? "",
      baseCurrency,
    });

    // Extract Trades
    for (const section of stmt.children.filter((c) => c.tag === "Trades")) {
      for (const node of section.children.filter((c) => c.tag === "Trade")) {
        const a = node.attributes;
        const symbol = (a.symbol ?? "").trim();
        const rawQty = num(a.quantity, Number.NaN);
        const rawPrice = num(a.tradePrice ?? a.price, Number.NaN);
        if (!symbol || !Number.isFinite(rawQty) || rawQty === 0 || !Number.isFinite(rawPrice) || rawPrice < 0) {
          warnings.push(`Skipped incomplete Trade row for symbol "${symbol || "(blank)"}".`);
          continue;
        }
        const currency = (a.currency ?? baseCurrency).trim().toUpperCase();
        const buySellAttr = (a.buySell ?? "").trim().toUpperCase();
        const buySell: "BUY" | "SELL" = buySellAttr.startsWith("SELL") || (!buySellAttr && rawQty < 0) ? "SELL" : "BUY";
        const tradeDate = normalizeIbkrDate(a.tradeDate ?? a.dateTime ?? a.reportDate);
        const dateTime = normalizeIbkrDateTime(a.dateTime, tradeDate);
        const assetCategory = (a.assetCategory ?? "STK").trim().toUpperCase();
        const exchange = (a.listingExchange ?? a.exchange ?? "").trim();

        trades.push({
          tradeID: (a.tradeID ?? "").trim(),
          ibExecID: (a.ibExecID ?? "").trim(),
          symbol,
          description: (a.description ?? symbol).trim(),
          assetCategory,
          assetClass: mapIbkrAssetClass(assetCategory, exchange, symbol, currency),
          buySell,
          isDrip: isDripTrade(a),
          quantity: Math.abs(rawQty),
          tradePrice: Math.abs(rawPrice),
          ibCommission: Math.abs(num(a.ibCommission, 0)),
          ibCommissionCurrency: (a.ibCommissionCurrency ?? currency).trim().toUpperCase(),
          currency,
          fxRateToBase: num(a.fxRateToBase, 1) || 1,
          tradeDate,
          dateTime,
          exchange,
          notes: (a.notes ?? a.code ?? "").trim(),
          transactionType: (a.transactionType ?? "").trim(),
          accountId: (a.accountId ?? accountId).trim(),
          statementBaseCurrency: baseCurrency,
        });
      }
    }

    // Extract CashTransactions
    for (const section of stmt.children.filter((c) => c.tag === "CashTransactions")) {
      for (const node of section.children.filter((c) => c.tag === "CashTransaction")) {
        const a = node.attributes;
        const amount = num(a.amount, Number.NaN);
        const type = (a.type ?? "").trim();
        if (!Number.isFinite(amount) || amount === 0) {
          warnings.push(`Skipped zero/invalid CashTransaction "${a.description ?? type}".`);
          continue;
        }
        const currency = (a.currency ?? baseCurrency).trim().toUpperCase();
        const date = normalizeIbkrDate(a.dateTime ?? a.reportDate ?? a.settleDate);
        const dateTime = normalizeIbkrDateTime(a.dateTime ?? a.reportDate, date);
        const rawQty = a.quantity ? Math.abs(num(a.quantity, 0)) : undefined;
        const rawPrice = a.tradePrice ?? a.price ? Math.abs(num(a.tradePrice ?? a.price, 0)) : undefined;

        cashTransactions.push({
          transactionID: (a.transactionID ?? "").trim(),
          type,
          kind: classifyCashType(type, amount),
          symbol: (a.symbol ?? "").trim(),
          description: (a.description ?? type).trim(),
          amount,
          currency,
          fxRateToBase: num(a.fxRateToBase, 1) || 1,
          date,
          dateTime,
          actionID: (a.actionID ?? "").trim(),
          assetCategory: (a.assetCategory ?? "").trim().toUpperCase(),
          accountId: (a.accountId ?? accountId).trim(),
          statementBaseCurrency: baseCurrency,
          ...(rawQty && rawQty > 0 ? { quantity: rawQty } : {}),
          ...(rawPrice && rawPrice > 0 ? { tradePrice: rawPrice } : {}),
        });
      }
    }

    // Extract OpenPositions (read-only reconciliation metadata)
    for (const section of stmt.children.filter((c) => c.tag === "OpenPositions")) {
      for (const node of section.children.filter((c) => c.tag === "OpenPosition")) {
        const a = node.attributes;
        const symbol = (a.symbol ?? "").trim();
        if (!symbol) continue;
        const currency = (a.currency ?? baseCurrency).trim().toUpperCase();
        const assetCategory = (a.assetCategory ?? "STK").trim().toUpperCase();
        const listingExchange = (a.listingExchange ?? a.exchange ?? "").trim();
        openPositions.push({
          symbol,
          description: (a.description ?? symbol).trim(),
          assetCategory,
          assetClass: mapIbkrAssetClass(assetCategory, listingExchange, symbol, currency),
          position: num(a.position, 0),
          markPrice: num(a.markPrice, 0),
          positionValue: num(a.positionValue, 0),
          costBasisPrice: num(a.costBasisPrice, 0),
          costBasisMoney: num(a.costBasisMoney, 0),
          fifoPnlUnrealized: num(a.fifoPnlUnrealized, 0),
          currency,
          fxRateToBase: num(a.fxRateToBase, 1) || 1,
          reportDate: normalizeIbkrDate(a.reportDate),
          listingExchange,
          accountId: (a.accountId ?? accountId).trim(),
        });
      }
    }
  }

  return {
    queryName: root.attributes.queryName ?? "IBKR Flex Query",
    statements,
    trades,
    cashTransactions,
    openPositions,
    warnings,
  };
}
