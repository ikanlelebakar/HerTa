import {
  IbkrFlexError,
  mapIbkrErrorCode,
  parseFlexSendResponse,
  parseFlexStatementXml,
  type ParsedFlexStatement,
} from "./ibkr-xml";

export const IBKR_PRIMARY_BASE_URL = "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService";
export const IBKR_FALLBACK_BASE_URL = "https://gdcdyn.interactivebrokers.com/AccountManagement/FlexWebService";

export interface HttpTransportRequest {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface HttpTransportResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export type HttpTransport = (url: string, init?: HttpTransportRequest) => Promise<HttpTransportResponse>;

export interface IbkrFlexConnectorOptions {
  transport: HttpTransport;
  primaryBaseUrl?: string;
  fallbackBaseUrl?: string;
  maxRetries?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export interface IbkrFetchParams {
  token: string;
  queryId: string;
  signal?: AbortSignal;
}

export interface IbkrFetchResult {
  xml: string;
  parsed: ParsedFlexStatement;
  referenceCode: string;
  host: string;
  fetchedAt: string;
}

function defaultDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Request aborted."));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Request aborted."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function allowedIbkrStatementUrl(rawUrl: string | undefined, activeBaseUrl: string): string {
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "https:" && /(?:^|\.)interactivebrokers\.com$/i.test(parsed.hostname)) {
        return rawUrl.replace(/\?.*$/, "");
      }
    } catch {
      /* fall through to configured base URL */
    }
  }
  return `${activeBaseUrl.replace(/\/+$/, "")}/GetStatement`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Read-only Interactive Brokers Flex Web Service v3 connector.
 * Runs two-step SendRequest -> GetStatement polling with bounded backoff and strict token redaction.
 */
export class IbkrFlexConnector {
  private readonly transport: HttpTransport;
  private readonly primaryBaseUrl: string;
  private readonly fallbackBaseUrl: string;
  private readonly maxRetries: number;
  private readonly initialDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;

  constructor(options: IbkrFlexConnectorOptions) {
    this.transport = options.transport;
    this.primaryBaseUrl = (options.primaryBaseUrl ?? IBKR_PRIMARY_BASE_URL).replace(/\/+$/, "");
    this.fallbackBaseUrl = (options.fallbackBaseUrl ?? IBKR_FALLBACK_BASE_URL).replace(/\/+$/, "");
    this.maxRetries = Math.max(0, options.maxRetries ?? 5);
    this.initialDelayMs = Math.max(0, options.initialDelayMs ?? 1500);
    this.maxDelayMs = Math.max(this.initialDelayMs, options.maxDelayMs ?? 10_000);
    this.delay = options.delay ?? defaultDelay;
    this.now = options.now ?? (() => Date.now());
  }

  private backoffMs(attempt: number): number {
    return Math.min(this.maxDelayMs, this.initialDelayMs * 2 ** attempt);
  }

  private async requestText(url: string, token: string, signal?: AbortSignal): Promise<HttpTransportResponse> {
    try {
      return await this.transport(url, {
        headers: { Accept: "application/xml, text/xml, */*" },
        signal,
      });
    } catch (err) {
      if (err instanceof IbkrFlexError) throw err;
      const msg = err instanceof Error ? err.message : "Network request to IBKR Flex failed.";
      throw new IbkrFlexError("OFFLINE_OR_CORS", msg, { token });
    }
  }

  private async sendRequestOnce(baseUrl: string, token: string, queryId: string, signal?: AbortSignal) {
    const url = `${baseUrl}/SendRequest?t=${encodeURIComponent(token)}&q=${encodeURIComponent(queryId)}&v=3`;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const response = await this.requestText(url, token, signal);
      if (response.status === 429) {
        if (attempt === this.maxRetries) {
          throw new IbkrFlexError("RATE_LIMITED", "IBKR Flex rate limit exceeded (HTTP 429).", { status: 429, token });
        }
        await this.delay(this.backoffMs(attempt), signal);
        continue;
      }
      if (!response.ok) {
        throw new IbkrFlexError("OFFLINE_OR_CORS", `IBKR Flex SendRequest failed with HTTP ${response.status}.`, {
          status: response.status,
          token,
        });
      }
      const body = await response.text();
      const send = parseFlexSendResponse(body, token);
      if (send.status === "Success" && send.referenceCode) {
        return {
          referenceCode: send.referenceCode,
          statementUrl: allowedIbkrStatementUrl(send.url, baseUrl),
          activeBaseUrl: baseUrl,
        };
      }
      if (send.errorCode === "1018") {
        if (attempt === this.maxRetries) {
          throw new IbkrFlexError("RATE_LIMITED", send.errorMessage ?? "IBKR Flex rate limit exceeded.", {
            ibkrCode: send.errorCode,
            token,
          });
        }
        await this.delay(this.backoffMs(attempt), signal);
        continue;
      }
      const code = mapIbkrErrorCode(send.errorCode);
      throw new IbkrFlexError(code, send.errorMessage ?? `IBKR Flex SendRequest failed (${send.status || "Fail"}).`, {
        ibkrCode: send.errorCode,
        token,
      });
    }
    throw new IbkrFlexError("RATE_LIMITED", "IBKR Flex SendRequest exceeded retry limit.", { token });
  }

  async fetchStatement(params: IbkrFetchParams): Promise<IbkrFetchResult> {
    const token = params.token.trim();
    const queryId = params.queryId.trim();
    if (!token) {
      throw new IbkrFlexError("INVALID_TOKEN", "IBKR Flex Token is required.");
    }
    if (!queryId) {
      throw new IbkrFlexError("INVALID_QUERY", "IBKR Flex Query ID is required.");
    }

    let sendResult: { referenceCode: string; statementUrl: string; activeBaseUrl: string };
    try {
      sendResult = await this.sendRequestOnce(this.primaryBaseUrl, token, queryId, params.signal);
    } catch (err) {
      const canFallback =
        this.fallbackBaseUrl
        && this.fallbackBaseUrl !== this.primaryBaseUrl
        && err instanceof IbkrFlexError
        && err.code === "OFFLINE_OR_CORS";
      if (!canFallback) throw err;
      sendResult = await this.sendRequestOnce(this.fallbackBaseUrl, token, queryId, params.signal);
    }

    const getUrl = `${sendResult.statementUrl}?q=${encodeURIComponent(sendResult.referenceCode)}&t=${encodeURIComponent(token)}&v=3`;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const response = await this.requestText(getUrl, token, params.signal);
      if (response.status === 429) {
        if (attempt === this.maxRetries) {
          throw new IbkrFlexError("RATE_LIMITED", "IBKR Flex GetStatement rate limited (HTTP 429).", {
            status: 429,
            token,
          });
        }
        await this.delay(this.backoffMs(attempt), params.signal);
        continue;
      }
      if (!response.ok) {
        throw new IbkrFlexError("OFFLINE_OR_CORS", `IBKR Flex GetStatement failed with HTTP ${response.status}.`, {
          status: response.status,
          token,
        });
      }
      const xml = await response.text();
      try {
        const parsed = parseFlexStatementXml(xml, token);
        return {
          xml,
          parsed,
          referenceCode: sendResult.referenceCode,
          host: hostOf(sendResult.statementUrl),
          fetchedAt: new Date(this.now()).toISOString(),
        };
      } catch (err) {
        if (err instanceof IbkrFlexError && (err.ibkrCode === "1019" || err.ibkrCode === "1018")) {
          if (attempt === this.maxRetries) {
            throw new IbkrFlexError(
              err.ibkrCode === "1018" ? "RATE_LIMITED" : "GENERATION_TIMEOUT",
              err.ibkrCode === "1018"
                ? "IBKR Flex rate limited while polling statement."
                : "IBKR Flex statement generation timed out (error 1019).",
              { ibkrCode: err.ibkrCode, token },
            );
          }
          await this.delay(this.backoffMs(attempt), params.signal);
          continue;
        }
        throw err;
      }
    }

    throw new IbkrFlexError("GENERATION_TIMEOUT", "IBKR Flex statement generation timed out.", { token });
  }
}
