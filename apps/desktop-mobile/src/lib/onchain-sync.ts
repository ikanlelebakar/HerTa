/**
 * Strictly device-local storage for On-Chain Watch Wallets, optional BYOK RPC URLs,
 * and cached balance snapshots (non-CRDT, never written to crdt_oplog or 18-table schema).
 */
import type { OnChainId, OnChainWalletSnapshot, WatchWalletEntry } from "@herta/importers-feeds";

const WATCH_WALLETS_KEY = "herta.onchain.wallets.v1";
const RPC_URLS_KEY = "herta.onchain.rpc.v1";
const SNAPSHOT_CACHE_KEY = "herta.onchain.cache.v1";

export type OnChainRpcConfig = Partial<Record<OnChainId, string>>;

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadWatchWallets(): WatchWalletEntry[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(WATCH_WALLETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is WatchWalletEntry =>
        Boolean(item && typeof item === "object" && typeof (item as WatchWalletEntry).id === "string" && typeof (item as WatchWalletEntry).address === "string"),
    );
  } catch {
    return [];
  }
}

export function saveWatchWallets(entries: WatchWalletEntry[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(WATCH_WALLETS_KEY, JSON.stringify(entries));
  } catch {
    /* private mode or quota: stays in RAM */
  }
}

export function loadOnChainRpcConfig(): OnChainRpcConfig {
  const store = storage();
  if (!store) return {};
  try {
    const raw = store.getItem(RPC_URLS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: OnChainRpcConfig = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) out[k as OnChainId] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function saveOnChainRpcConfig(config: OnChainRpcConfig): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(RPC_URLS_KEY, JSON.stringify(config));
  } catch {
    /* private mode or quota: stays in RAM */
  }
}

export function loadOnChainCache(): OnChainWalletSnapshot[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(SNAPSHOT_CACHE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as OnChainWalletSnapshot[];
  } catch {
    return [];
  }
}

export function saveOnChainCache(snapshots: OnChainWalletSnapshot[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(SNAPSHOT_CACHE_KEY, JSON.stringify(snapshots));
  } catch {
    /* private mode or quota: stays in RAM */
  }
}

export function clearOnChainStorage(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(WATCH_WALLETS_KEY);
    store.removeItem(RPC_URLS_KEY);
    store.removeItem(SNAPSHOT_CACHE_KEY);
  } catch {
    /* ignore */
  }
}
