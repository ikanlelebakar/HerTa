import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import type { FetchFn, FetchInit, FetchResponseLike } from "@herta/core-engine";
import {
  IbkrFlexError,
  OnChainRpcError,
  isTauriAllowlistError,
  type HttpTransport,
  type HttpTransportRequest,
  type HttpTransportResponse,
} from "@herta/importers-feeds";

const REQUEST_TIMEOUT_MS = 8000;
const IBKR_TIMEOUT_MS = 15000;
const ONCHAIN_TIMEOUT_MS = 12000;

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);
}

function timeoutSignal(existing?: AbortSignal, ms = REQUEST_TIMEOUT_MS): AbortSignal | undefined {
  if (existing) return existing;
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  return undefined;
}

/** Tauri uses reqwest (no CORS); browser dev falls back to webview fetch with a timeout. */
export const marketFetch: FetchFn = async (url: string, init?: FetchInit): Promise<FetchResponseLike> => {
  const headers: Record<string, string> | undefined = init?.headers;
  if (isTauriRuntime()) {
    const response = await tauriFetch(url, {
      method: "GET",
      headers,
      connectTimeout: REQUEST_TIMEOUT_MS,
      signal: timeoutSignal(init?.signal),
    });
    return { ok: response.ok, status: response.status, json: () => response.json() as Promise<unknown> };
  }
  const response = await globalThis.fetch(url, { method: "GET", headers, signal: timeoutSignal(init?.signal) });
  return { ok: response.ok, status: response.status, json: () => response.json() as Promise<unknown> };
};

/**
 * IBKR Flex HTTP transport: strictly routes through Tauri's native reqwest plugin.
 * Never invokes browser fetch for IBKR financial endpoints; throws OFFLINE_OR_CORS in browser mode
 * so the UI offers the Upload Flex XML fallback cleanly.
 */
export const ibkrHttpTransport: HttpTransport = async (
  url: string,
  init?: HttpTransportRequest,
): Promise<HttpTransportResponse> => {
  if (!isTauriRuntime()) {
    throw new IbkrFlexError(
      "OFFLINE_OR_CORS",
      "Direct IBKR Flex sync requires the HerTa desktop app (Tauri HTTP). Upload a Flex XML file in browser mode.",
    );
  }
  const response = await tauriFetch(url, {
    method: "GET",
    headers: init?.headers,
    connectTimeout: IBKR_TIMEOUT_MS,
    signal: timeoutSignal(init?.signal, IBKR_TIMEOUT_MS),
  });
  return {
    ok: response.ok,
    status: response.status,
    text: () => response.text(),
  };
};

/**
 * On-chain JSON-RPC transport: routes through Tauri's native reqwest plugin in desktop/mobile
 * builds and falls back to browser fetch when CORS allows (e.g. browser dev and E2E).
 * Detects Tauri HTTP scope denials for custom BYOK RPC hosts and surfaces an actionable error.
 */
export const onChainHttpTransport: HttpTransport = async (
  url: string,
  init?: HttpTransportRequest,
): Promise<HttpTransportResponse> => {
  const method = init?.method ?? "POST";
  const headers = init?.headers;
  const body = init?.body;
  const signal = timeoutSignal(init?.signal, ONCHAIN_TIMEOUT_MS);

  if (isTauriRuntime()) {
    try {
      const response = await tauriFetch(url, {
        method,
        headers,
        body,
        connectTimeout: ONCHAIN_TIMEOUT_MS,
        signal,
      });
      return { ok: response.ok, status: response.status, text: () => response.text() };
    } catch (err) {
      if (isTauriAllowlistError(err)) {
        throw new OnChainRpcError(
          "TAURI_ALLOWLIST_BLOCKED",
          `Custom RPC host ${url} is blocked by HerTa desktop HTTP allowlist. Use a built-in public RPC or add this host to src-tauri/capabilities/default.json.`,
          { endpoint: url },
        );
      }
      throw err;
    }
  }

  const response = await globalThis.fetch(url, { method, headers, body, signal });
  return { ok: response.ok, status: response.status, text: () => response.text() };
};
