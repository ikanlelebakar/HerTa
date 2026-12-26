/**
 * Watch-only on-chain wallet registry types, chain metadata, curated tokens, and strict address validation.
 * Rejects private keys and 12/24-word mnemonic seed phrases before accepting any watch address.
 */

export type EvmChainId = "ethereum" | "arbitrum" | "base" | "polygon" | "optimism" | "bsc";
export type OnChainId = EvmChainId | "solana";

export interface WatchTokenConfig {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
  isCustom?: boolean;
}

export interface WatchWalletEntry {
  id: string;
  label: string;
  chain: OnChainId;
  address: string;
  linkedWalletId?: string;
  trackedTokens: WatchTokenConfig[];
  lastSyncedAt: string | null;
}

export interface ChainMetadata {
  id: OnChainId;
  label: string;
  kind: "EVM" | "SOLANA";
  nativeSymbol: string;
  nativeName: string;
  nativeDecimals: number;
  defaultRpcUrls: readonly string[];
}

export const EVM_CHAIN_IDS: readonly EvmChainId[] = [
  "ethereum",
  "arbitrum",
  "base",
  "polygon",
  "optimism",
  "bsc",
];

export const ONCHAIN_IDS: readonly OnChainId[] = [...EVM_CHAIN_IDS, "solana"];

export const CHAIN_METADATA: Record<OnChainId, ChainMetadata> = {
  ethereum: {
    id: "ethereum",
    label: "Ethereum",
    kind: "EVM",
    nativeSymbol: "ETH",
    nativeName: "Ethereum",
    nativeDecimals: 18,
    defaultRpcUrls: [
      "https://ethereum-rpc.publicnode.com",
      "https://cloudflare-eth.com",
    ],
  },
  arbitrum: {
    id: "arbitrum",
    label: "Arbitrum",
    kind: "EVM",
    nativeSymbol: "ETH",
    nativeName: "Ethereum",
    nativeDecimals: 18,
    defaultRpcUrls: [
      "https://arbitrum-one-rpc.publicnode.com",
      "https://arb1.arbitrum.io/rpc",
    ],
  },
  base: {
    id: "base",
    label: "Base",
    kind: "EVM",
    nativeSymbol: "ETH",
    nativeName: "Ethereum",
    nativeDecimals: 18,
    defaultRpcUrls: [
      "https://base-rpc.publicnode.com",
      "https://mainnet.base.org",
    ],
  },
  polygon: {
    id: "polygon",
    label: "Polygon",
    kind: "EVM",
    nativeSymbol: "POL",
    nativeName: "Polygon",
    nativeDecimals: 18,
    defaultRpcUrls: [
      "https://polygon-bor-rpc.publicnode.com",
      "https://polygon-rpc.com",
    ],
  },
  optimism: {
    id: "optimism",
    label: "Optimism",
    kind: "EVM",
    nativeSymbol: "ETH",
    nativeName: "Ethereum",
    nativeDecimals: 18,
    defaultRpcUrls: [
      "https://optimism-rpc.publicnode.com",
      "https://mainnet.optimism.io",
    ],
  },
  bsc: {
    id: "bsc",
    label: "BNB Smart Chain",
    kind: "EVM",
    nativeSymbol: "BNB",
    nativeName: "BNB",
    nativeDecimals: 18,
    defaultRpcUrls: [
      "https://bsc-rpc.publicnode.com",
      "https://bsc-dataseed.binance.org",
    ],
  },
  solana: {
    id: "solana",
    label: "Solana",
    kind: "SOLANA",
    nativeSymbol: "SOL",
    nativeName: "Solana",
    nativeDecimals: 9,
    defaultRpcUrls: [
      "https://api.mainnet-beta.solana.com",
      "https://solana-rpc.publicnode.com",
    ],
  },
};

export const CURATED_EVM_TOKENS: Record<EvmChainId, readonly WatchTokenConfig[]> = {
  ethereum: [
    { symbol: "USDC", name: "USD Coin", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
    { symbol: "USDT", name: "Tether USD", address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", decimals: 6 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", decimals: 8 },
    { symbol: "DAI", name: "Dai Stablecoin", address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", decimals: 18 },
  ],
  arbitrum: [
    { symbol: "USDC", name: "USD Coin", address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
    { symbol: "USDT", name: "Tether USD", address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f", decimals: 8 },
    { symbol: "DAI", name: "Dai Stablecoin", address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", decimals: 18 },
  ],
  base: [
    { symbol: "USDC", name: "USD Coin", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6 },
    { symbol: "USDT", name: "Tether USD", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", decimals: 6 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x0555E30da8f98308EdB960aa94C0Db47230d2B9c", decimals: 8 },
    { symbol: "DAI", name: "Dai Stablecoin", address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", decimals: 18 },
  ],
  polygon: [
    { symbol: "USDC", name: "USD Coin", address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", decimals: 6 },
    { symbol: "USDT", name: "Tether USD", address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", decimals: 6 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6", decimals: 8 },
    { symbol: "DAI", name: "Dai Stablecoin", address: "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063", decimals: 18 },
  ],
  optimism: [
    { symbol: "USDC", name: "USD Coin", address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", decimals: 6 },
    { symbol: "USDT", name: "Tether USD", address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", decimals: 6 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x68f180fcCe6836688e9084f035309E29Bf0A2095", decimals: 8 },
    { symbol: "DAI", name: "Dai Stablecoin", address: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", decimals: 18 },
  ],
  bsc: [
    { symbol: "USDC", name: "USD Coin", address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", decimals: 18 },
    { symbol: "USDT", name: "Tether USD", address: "0x55d398326f99059fF775485246999027B3197955", decimals: 18 },
    { symbol: "WETH", name: "Wrapped Ether", address: "0x2170Ed0880ac9A755fd29B2688956BD959F933F8", decimals: 18 },
    { symbol: "WBTC", name: "Wrapped Bitcoin", address: "0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c", decimals: 18 },
    { symbol: "DAI", name: "Dai Stablecoin", address: "0x1AF3F329e8BE154074D8769D1FFa4eE058B1DBc3", decimals: 18 },
  ],
};

export const CURATED_SOLANA_TOKENS: readonly WatchTokenConfig[] = [
  { symbol: "USDC", name: "USD Coin", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
  { symbol: "USDT", name: "Tether USD", address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6 },
  { symbol: "JitoSOL", name: "Jito Staked SOL", address: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", decimals: 9 },
  { symbol: "mSOL", name: "Marinade Staked SOL", address: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", decimals: 9 },
  { symbol: "WBTC", name: "Wrapped Bitcoin (Portal)", address: "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", decimals: 8 },
];

export type AddressValidationErrorCode =
  | "EMPTY"
  | "PRIVATE_KEY_DETECTED"
  | "MNEMONIC_DETECTED"
  | "INVALID_EVM_ADDRESS"
  | "INVALID_SOLANA_ADDRESS";

export type AddressValidationResult =
  | { ok: true; normalizedAddress: string }
  | { ok: false; code: AddressValidationErrorCode; reason: string };

const MNEMONIC_LENGTHS = new Set([12, 15, 18, 21, 24]);
const BASE58_SOLANA_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const BASE58_SOLANA_KEYPAIR_RE = /^[1-9A-HJ-NP-Za-km-z]{87,88}$/;
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_PRIVATE_KEY_RE = /^(?:0x)?[0-9a-fA-F]{64}$/;

export function isEvmChain(chain: OnChainId): chain is EvmChainId {
  return chain !== "solana";
}

function looksLikeMnemonic(value: string): boolean {
  const words = value.split(/\s+/).filter(Boolean);
  if (!MNEMONIC_LENGTHS.has(words.length)) return false;
  return words.every((w) => /^[a-zA-Z]{2,}$/.test(w));
}

function looksLikePrivateKey(value: string): boolean {
  if (HEX_PRIVATE_KEY_RE.test(value)) return true;
  if (BASE58_SOLANA_KEYPAIR_RE.test(value)) return true;
  // Solana JSON keypair byte array (e.g. [12, 34, ...])
  if (/^\[\s*\d+(?:\s*,\s*\d+){31,}\s*\]$/.test(value)) return true;
  return false;
}

/** Validate a public watch-only address and strictly reject private keys or mnemonics. */
export function validateOnChainAddress(address: string, chain: OnChainId): AddressValidationResult {
  const trimmed = address.trim();
  if (!trimmed) {
    return { ok: false, code: "EMPTY", reason: "Public wallet address is required." };
  }
  if (looksLikeMnemonic(trimmed)) {
    return {
      ok: false,
      code: "MNEMONIC_DETECTED",
      reason: "Never enter a seed phrase or mnemonic. HerTa watch-only wallets accept public addresses only.",
    };
  }
  if (looksLikePrivateKey(trimmed)) {
    return {
      ok: false,
      code: "PRIVATE_KEY_DETECTED",
      reason: "Never enter a private key. HerTa watch-only wallets accept public addresses only.",
    };
  }

  if (isEvmChain(chain)) {
    if (!EVM_ADDRESS_RE.test(trimmed)) {
      return {
        ok: false,
        code: "INVALID_EVM_ADDRESS",
        reason: "Enter a valid EVM public address (0x followed by 40 hex characters).",
      };
    }
    return { ok: true, normalizedAddress: trimmed };
  }

  if (!BASE58_SOLANA_RE.test(trimmed)) {
    return {
      ok: false,
      code: "INVALID_SOLANA_ADDRESS",
      reason: "Enter a valid Solana base58 public address (32 to 44 characters, excluding 0, O, I, l).",
    };
  }
  return { ok: true, normalizedAddress: trimmed };
}

export function validateRpcUrl(url: string): { ok: true; normalizedUrl: string } | { ok: false; reason: string } {
  const trimmed = url.trim();
  if (!trimmed) return { ok: true, normalizedUrl: "" };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return { ok: false, reason: "Custom RPC URL must use HTTPS." };
    }
    return { ok: true, normalizedUrl: parsed.toString().replace(/\/+$/, "") };
  } catch {
    return { ok: false, reason: "Enter a valid HTTPS RPC URL." };
  }
}

export function isSameChainAddress(a: string, b: string, chain: OnChainId): boolean {
  return isEvmChain(chain)
    ? a.trim().toLowerCase() === b.trim().toLowerCase()
    : a.trim() === b.trim();
}
