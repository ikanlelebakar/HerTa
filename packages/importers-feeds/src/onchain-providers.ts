/**
 * Tiered free-first EVM and Solana read-only JSON-RPC balance providers.
 * Pure transport-injected modules: no direct fetch or UI imports.
 */
import type { HttpTransport } from "./ibkr-connector";
import { formatUnitsBigInt, parseLamports, parseRawTokenAmount, parseUint256Hex, unitsBigIntToNumber } from "./onchain-units";
import {
  CHAIN_METADATA,
  CURATED_EVM_TOKENS,
  CURATED_SOLANA_TOKENS,
  isEvmChain,
  type EvmChainId,
  type OnChainId,
  type WatchTokenConfig,
  type WatchWalletEntry,
} from "./onchain-validation";

export const ERC20_BALANCE_OF_SELECTOR = "0x70a08231";
export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

export type OnChainRpcErrorCode =
  | "RATE_LIMITED"
  | "TAURI_ALLOWLIST_BLOCKED"
  | "RPC_ERROR"
  | "NETWORK_ERROR"
  | "INVALID_RESPONSE";

export class OnChainRpcError extends Error {
  readonly code: OnChainRpcErrorCode;
  readonly endpoint?: string;
  readonly status?: number;

  constructor(code: OnChainRpcErrorCode, message: string, options?: { endpoint?: string; status?: number }) {
    super(message);
    this.name = "OnChainRpcError";
    this.code = code;
    this.endpoint = options?.endpoint;
    this.status = options?.status;
  }
}

export interface OnChainBalanceItem {
  symbol: string;
  name: string;
  chain: OnChainId;
  isNative: boolean;
  contractAddress: string | null;
  decimals: number;
  rawBalance: string;
  formattedBalance: string;
  quantity: number;
}

export interface OnChainWalletSnapshot {
  watchId: string;
  chain: OnChainId;
  address: string;
  label: string;
  linkedWalletId?: string;
  balances: OnChainBalanceItem[];
  fetchedAt: string;
  rpcEndpoint: string;
  isStale: boolean;
  error?: string | null;
}

export function isTauriAllowlistError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /not allowed on the configured scope|url not allowed|forbidden url|scope/i.test(msg);
}

/** Encode ERC-20 `balanceOf(address)` ABI call: 0x70a08231 + 32-byte zero-padded address. */
export function encodeErc20BalanceOf(walletAddress: string): string {
  const hex = walletAddress.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hex)) {
    throw new Error(`Cannot ABI-encode invalid EVM address: ${walletAddress}`);
  }
  return `${ERC20_BALANCE_OF_SELECTOR}${hex.padStart(64, "0")}`;
}

interface JsonRpcEnvelope {
  result?: unknown;
  error?: { code?: number; message?: string };
}

let rpcIdSeq = 1;

async function postJsonRpc(
  transport: HttpTransport,
  endpoint: string,
  method: string,
  params: unknown[],
  signal?: AbortSignal,
): Promise<unknown> {
  let response;
  try {
    response = await transport(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcIdSeq++, method, params }),
      signal,
    });
  } catch (err) {
    if (err instanceof OnChainRpcError) throw err;
    if (isTauriAllowlistError(err)) {
      throw new OnChainRpcError(
        "TAURI_ALLOWLIST_BLOCKED",
        `Custom RPC host ${endpoint} is blocked by HerTa desktop HTTP allowlist. Use a default public RPC or add this host to src-tauri/capabilities/default.json.`,
        { endpoint },
      );
    }
    throw new OnChainRpcError(
      "NETWORK_ERROR",
      err instanceof Error ? err.message : `Network error calling ${endpoint}`,
      { endpoint },
    );
  }

  if (response.status === 429) {
    throw new OnChainRpcError("RATE_LIMITED", `RPC rate limited (HTTP 429) at ${endpoint}`, { endpoint, status: 429 });
  }
  if (!response.ok) {
    throw new OnChainRpcError("RPC_ERROR", `RPC HTTP ${response.status} from ${endpoint}`, { endpoint, status: response.status });
  }

  let parsed: JsonRpcEnvelope;
  try {
    parsed = JSON.parse(await response.text()) as JsonRpcEnvelope;
  } catch {
    throw new OnChainRpcError("INVALID_RESPONSE", `Invalid JSON-RPC response from ${endpoint}`, { endpoint });
  }
  if (parsed.error) {
    throw new OnChainRpcError(
      "RPC_ERROR",
      parsed.error.message ?? `JSON-RPC error ${parsed.error.code ?? ""}`.trim(),
      { endpoint },
    );
  }
  return parsed.result;
}

async function callWithFailover<T>(
  endpoints: readonly string[],
  customEndpoint: string | undefined,
  fn: (endpoint: string) => Promise<T>,
): Promise<{ value: T; endpoint: string }> {
  let lastError: unknown = null;
  for (const endpoint of endpoints) {
    try {
      const value = await fn(endpoint);
      return { value, endpoint };
    } catch (err) {
      // Surface Tauri allowlist scope blocks on explicit BYOK endpoints immediately so the user gets actionable feedback.
      if (err instanceof OnChainRpcError && err.code === "TAURI_ALLOWLIST_BLOCKED" && endpoint === customEndpoint) {
        throw err;
      }
      lastError = err;
    }
  }
  if (lastError instanceof OnChainRpcError) throw lastError;
  throw new OnChainRpcError(
    "NETWORK_ERROR",
    lastError instanceof Error ? lastError.message : "All RPC endpoints failed.",
  );
}

export interface EvmOnChainProviderOptions {
  transport: HttpTransport;
  customRpcUrls?: Partial<Record<EvmChainId, string>>;
  now?: () => number;
}

export class EvmOnChainProvider {
  private readonly transport: HttpTransport;
  private readonly customRpcUrls: Partial<Record<EvmChainId, string>>;
  private readonly now: () => number;

  constructor(options: EvmOnChainProviderOptions) {
    this.transport = options.transport;
    this.customRpcUrls = options.customRpcUrls ?? {};
    this.now = options.now ?? (() => Date.now());
  }

  endpointsFor(chain: EvmChainId): { endpoints: string[]; custom?: string } {
    const custom = this.customRpcUrls[chain]?.trim() || undefined;
    const defaults = CHAIN_METADATA[chain].defaultRpcUrls;
    const endpoints = custom ? [custom, ...defaults.filter((u) => u !== custom)] : [...defaults];
    return { endpoints, custom };
  }

  async fetchWalletBalances(entry: WatchWalletEntry, options?: { signal?: AbortSignal }): Promise<OnChainWalletSnapshot> {
    if (!isEvmChain(entry.chain)) {
      throw new OnChainRpcError("RPC_ERROR", `EvmOnChainProvider cannot query non-EVM chain ${entry.chain}.`);
    }
    const chain = entry.chain;
    const meta = CHAIN_METADATA[chain];
    const { endpoints, custom } = this.endpointsFor(chain);

    const nativeCall = await callWithFailover(endpoints, custom, async (endpoint) => {
      const result = await postJsonRpc(this.transport, endpoint, "eth_getBalance", [entry.address, "latest"], options?.signal);
      if (typeof result !== "string") {
        throw new OnChainRpcError("INVALID_RESPONSE", `Invalid eth_getBalance result from ${endpoint}`, { endpoint });
      }
      return parseUint256Hex(result);
    });

    const activeEndpoint = nativeCall.endpoint;
    const orderedAfterNative = [activeEndpoint, ...endpoints.filter((u) => u !== activeEndpoint)];

    const balances: OnChainBalanceItem[] = [
      {
        symbol: meta.nativeSymbol,
        name: meta.nativeName,
        chain,
        isNative: true,
        contractAddress: null,
        decimals: meta.nativeDecimals,
        rawBalance: nativeCall.value.toString(),
        formattedBalance: formatUnitsBigInt(nativeCall.value, meta.nativeDecimals),
        quantity: unitsBigIntToNumber(nativeCall.value, meta.nativeDecimals),
      },
    ];

    const tokenMap = new Map<string, { config: WatchTokenConfig; explicit: boolean }>();
    for (const curated of CURATED_EVM_TOKENS[chain]) {
      tokenMap.set(curated.address.toLowerCase(), { config: curated, explicit: false });
    }
    for (const tracked of entry.trackedTokens) {
      tokenMap.set(tracked.address.toLowerCase(), { config: tracked, explicit: true });
    }

    const callData = encodeErc20BalanceOf(entry.address);
    for (const { config, explicit } of tokenMap.values()) {
      try {
        const tokenCall = await callWithFailover(orderedAfterNative, custom, async (endpoint) => {
          const result = await postJsonRpc(
            this.transport,
            endpoint,
            "eth_call",
            [{ to: config.address, data: callData }, "latest"],
            options?.signal,
          );
          if (typeof result !== "string") return 0n;
          return parseUint256Hex(result);
        });
        if (tokenCall.value > 0n || explicit) {
          balances.push({
            symbol: config.symbol,
            name: config.name,
            chain,
            isNative: false,
            contractAddress: config.address,
            decimals: config.decimals,
            rawBalance: tokenCall.value.toString(),
            formattedBalance: formatUnitsBigInt(tokenCall.value, config.decimals),
            quantity: unitsBigIntToNumber(tokenCall.value, config.decimals),
          });
        }
      } catch (err) {
        if (err instanceof OnChainRpcError && err.code === "TAURI_ALLOWLIST_BLOCKED") throw err;
        // Skip individual ERC-20 call failures so a single broken contract does not fail the whole wallet.
      }
    }

    return {
      watchId: entry.id,
      chain,
      address: entry.address,
      label: entry.label,
      linkedWalletId: entry.linkedWalletId,
      balances,
      fetchedAt: new Date(this.now()).toISOString(),
      rpcEndpoint: activeEndpoint,
      isStale: false,
      error: null,
    };
  }
}

export interface SolanaOnChainProviderOptions {
  transport: HttpTransport;
  customRpcUrl?: string;
  now?: () => number;
}

interface SolanaTokenAccountRow {
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: {
            amount?: string;
            decimals?: number;
          };
        };
      };
    };
  };
}

export class SolanaOnChainProvider {
  private readonly transport: HttpTransport;
  private readonly customRpcUrl?: string;
  private readonly now: () => number;

  constructor(options: SolanaOnChainProviderOptions) {
    this.transport = options.transport;
    this.customRpcUrl = options.customRpcUrl?.trim() || undefined;
    this.now = options.now ?? (() => Date.now());
  }

  endpoints(): { endpoints: string[]; custom?: string } {
    const custom = this.customRpcUrl;
    const defaults = CHAIN_METADATA.solana.defaultRpcUrls;
    const endpoints = custom ? [custom, ...defaults.filter((u) => u !== custom)] : [...defaults];
    return { endpoints, custom };
  }

  async fetchWalletBalances(entry: WatchWalletEntry, options?: { signal?: AbortSignal }): Promise<OnChainWalletSnapshot> {
    if (entry.chain !== "solana") {
      throw new OnChainRpcError("RPC_ERROR", `SolanaOnChainProvider cannot query chain ${entry.chain}.`);
    }
    const meta = CHAIN_METADATA.solana;
    const { endpoints, custom } = this.endpoints();

    const nativeCall = await callWithFailover(endpoints, custom, async (endpoint) => {
      const result = await postJsonRpc(
        this.transport,
        endpoint,
        "getBalance",
        [entry.address, { commitment: "confirmed" }],
        options?.signal,
      ) as { value?: number | string } | undefined;
      if (!result || (typeof result.value !== "number" && typeof result.value !== "string")) {
        throw new OnChainRpcError("INVALID_RESPONSE", `Invalid Solana getBalance result from ${endpoint}`, { endpoint });
      }
      return parseLamports(result.value);
    });

    const activeEndpoint = nativeCall.endpoint;
    const orderedAfterNative = [activeEndpoint, ...endpoints.filter((u) => u !== activeEndpoint)];

    const balances: OnChainBalanceItem[] = [
      {
        symbol: meta.nativeSymbol,
        name: meta.nativeName,
        chain: "solana",
        isNative: true,
        contractAddress: null,
        decimals: meta.nativeDecimals,
        rawBalance: nativeCall.value.toString(),
        formattedBalance: formatUnitsBigInt(nativeCall.value, meta.nativeDecimals),
        quantity: unitsBigIntToNumber(nativeCall.value, meta.nativeDecimals),
      },
    ];

    const knownMints = new Map<string, { config: WatchTokenConfig; explicit: boolean }>();
    for (const curated of CURATED_SOLANA_TOKENS) {
      knownMints.set(curated.address, { config: curated, explicit: false });
    }
    for (const tracked of entry.trackedTokens) {
      knownMints.set(tracked.address, { config: tracked, explicit: true });
    }

    const splCall = await callWithFailover(orderedAfterNative, custom, async (endpoint) => {
      const result = await postJsonRpc(
        this.transport,
        endpoint,
        "getTokenAccountsByOwner",
        [
          entry.address,
          { programId: SPL_TOKEN_PROGRAM_ID },
          { encoding: "jsonParsed", commitment: "confirmed" },
        ],
        options?.signal,
      ) as { value?: SolanaTokenAccountRow[] } | undefined;
      return Array.isArray(result?.value) ? result.value : [];
    });

    // Aggregate multiple SPL token accounts sharing the same mint with BigInt precision.
    const mintTotals = new Map<string, { raw: bigint; decimals: number }>();
    for (const row of splCall.value) {
      const info = row.account?.data?.parsed?.info;
      const mint = info?.mint;
      const amountStr = info?.tokenAmount?.amount;
      const decimals = info?.tokenAmount?.decimals;
      if (!mint || !amountStr || typeof decimals !== "number") continue;
      let raw: bigint;
      try {
        raw = parseRawTokenAmount(amountStr);
      } catch {
        continue;
      }
      const prev = mintTotals.get(mint);
      mintTotals.set(mint, {
        raw: (prev?.raw ?? 0n) + raw,
        decimals: prev?.decimals ?? decimals,
      });
    }

    const emittedMints = new Set<string>();
    for (const [mint, total] of mintTotals.entries()) {
      const known = knownMints.get(mint);
      if (total.raw === 0n && !known?.explicit) continue;
      const decimals = known?.config.decimals ?? total.decimals;
      const symbol = known?.config.symbol ?? `SPL-${mint.slice(0, 4)}`;
      const name = known?.config.name ?? `SPL Token (${mint.slice(0, 6)})`;
      balances.push({
        symbol,
        name,
        chain: "solana",
        isNative: false,
        contractAddress: mint,
        decimals,
        rawBalance: total.raw.toString(),
        formattedBalance: formatUnitsBigInt(total.raw, decimals),
        quantity: unitsBigIntToNumber(total.raw, decimals),
      });
      emittedMints.add(mint);
    }

    for (const [mint, { config, explicit }] of knownMints.entries()) {
      if (!explicit || emittedMints.has(mint)) continue;
      balances.push({
        symbol: config.symbol,
        name: config.name,
        chain: "solana",
        isNative: false,
        contractAddress: mint,
        decimals: config.decimals,
        rawBalance: "0",
        formattedBalance: "0",
        quantity: 0,
      });
    }

    return {
      watchId: entry.id,
      chain: "solana",
      address: entry.address,
      label: entry.label,
      linkedWalletId: entry.linkedWalletId,
      balances,
      fetchedAt: new Date(this.now()).toISOString(),
      rpcEndpoint: activeEndpoint,
      isStale: false,
      error: null,
    };
  }
}

export const DEFAULT_ONCHAIN_CACHE_TTL_MS = 60_000;

export function isOnChainCacheFresh(
  snapshot: OnChainWalletSnapshot | undefined,
  now: Date = new Date(),
  ttlMs = DEFAULT_ONCHAIN_CACHE_TTL_MS,
): boolean {
  if (!snapshot || !snapshot.fetchedAt || snapshot.isStale) return false;
  const age = now.getTime() - Date.parse(snapshot.fetchedAt);
  return Number.isFinite(age) && age >= 0 && age < ttlMs;
}

export interface OnChainSyncError {
  watchId: string;
  chain: OnChainId;
  address: string;
  code: OnChainRpcErrorCode;
  message: string;
}

export interface SyncOnChainWalletsOptions {
  transport: HttpTransport;
  customRpcUrls?: Partial<Record<OnChainId, string>>;
  force?: boolean;
  ttlMs?: number;
  now?: () => Date;
  signal?: AbortSignal;
}

export interface SyncOnChainWalletsResult {
  snapshots: OnChainWalletSnapshot[];
  errors: OnChainSyncError[];
  fetchedAt: string;
}

/**
 * Sync watch wallets with TTL caching and offline stale fallback.
 * Read-only: never mutates journal_entries, asset_trades, envelopes, or crdt_oplog.
 */
export async function syncOnChainWallets(
  entries: WatchWalletEntry[],
  existingSnapshots: OnChainWalletSnapshot[],
  options: SyncOnChainWalletsOptions,
): Promise<SyncOnChainWalletsResult> {
  const nowDate = (options.now ?? (() => new Date()))();
  const nowIso = nowDate.toISOString();
  const ttlMs = options.ttlMs ?? DEFAULT_ONCHAIN_CACHE_TTL_MS;

  const existingById = new Map(existingSnapshots.map((s) => [s.watchId, s]));
  const customEvm: Partial<Record<EvmChainId, string>> = {};
  if (options.customRpcUrls) {
    for (const [key, val] of Object.entries(options.customRpcUrls)) {
      if (key !== "solana" && val) customEvm[key as EvmChainId] = val;
    }
  }
  const evmProvider = new EvmOnChainProvider({
    transport: options.transport,
    customRpcUrls: customEvm,
    now: () => nowDate.getTime(),
  });
  const solProvider = new SolanaOnChainProvider({
    transport: options.transport,
    customRpcUrl: options.customRpcUrls?.solana,
    now: () => nowDate.getTime(),
  });

  const snapshots: OnChainWalletSnapshot[] = [];
  const errors: OnChainSyncError[] = [];

  for (const entry of entries) {
    const cached = existingById.get(entry.id);
    if (!options.force && isOnChainCacheFresh(cached, nowDate, ttlMs) && cached) {
      snapshots.push({
        ...cached,
        label: entry.label,
        linkedWalletId: entry.linkedWalletId,
      });
      continue;
    }

    try {
      const fresh = isEvmChain(entry.chain)
        ? await evmProvider.fetchWalletBalances(entry, { signal: options.signal })
        : await solProvider.fetchWalletBalances(entry, { signal: options.signal });
      snapshots.push(fresh);
    } catch (err) {
      const rpcErr = err instanceof OnChainRpcError
        ? err
        : new OnChainRpcError("NETWORK_ERROR", err instanceof Error ? err.message : "On-chain sync failed.");
      errors.push({
        watchId: entry.id,
        chain: entry.chain,
        address: entry.address,
        code: rpcErr.code,
        message: rpcErr.message,
      });
      if (cached) {
        snapshots.push({
          ...cached,
          label: entry.label,
          linkedWalletId: entry.linkedWalletId,
          isStale: true,
          error: rpcErr.message,
        });
      }
    }
  }

  return { snapshots, errors, fetchedAt: nowIso };
}
