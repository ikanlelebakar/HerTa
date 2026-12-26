/**
 * Device-local IBKR Flex Web Service configuration.
 * Stored strictly in localStorage (non-CRDT, never written to crdt_oplog or synced).
 */

const IBKR_CONFIG_KEY = "herta.ibkr.flex.v1";

export type IbkrHostPreference = "ndcdyn" | "gdcdyn";

export interface IbkrFlexConfig {
  token: string;
  queryId: string;
  defaultWalletId: string;
  host: IbkrHostPreference;
  lastSyncedAt: string | null;
}

export const DEFAULT_IBKR_CONFIG: IbkrFlexConfig = {
  token: "",
  queryId: "",
  defaultWalletId: "",
  host: "ndcdyn",
  lastSyncedAt: null,
};

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadIbkrConfig(): IbkrFlexConfig {
  const store = storage();
  if (!store) return { ...DEFAULT_IBKR_CONFIG };
  try {
    const raw = store.getItem(IBKR_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_IBKR_CONFIG };
    const parsed = JSON.parse(raw) as Partial<IbkrFlexConfig>;
    return {
      token: typeof parsed.token === "string" ? parsed.token : "",
      queryId: typeof parsed.queryId === "string" ? parsed.queryId : "",
      defaultWalletId: typeof parsed.defaultWalletId === "string" ? parsed.defaultWalletId : "",
      host: parsed.host === "gdcdyn" ? "gdcdyn" : "ndcdyn",
      lastSyncedAt: typeof parsed.lastSyncedAt === "string" ? parsed.lastSyncedAt : null,
    };
  } catch {
    return { ...DEFAULT_IBKR_CONFIG };
  }
}

export function saveIbkrConfig(config: IbkrFlexConfig): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(IBKR_CONFIG_KEY, JSON.stringify(config));
  } catch {
    /* private mode or quota: credentials stay in RAM only */
  }
}

export function clearIbkrConfigStorage(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(IBKR_CONFIG_KEY);
  } catch {
    /* ignore */
  }
}
