import { describe, expect, it } from "vitest";
import {
  buildCleanSnapshot,
  buildSnapshotIndex,
  computePortfolio,
  type Asset,
  type AssetTrade,
  type MarketPrice,
} from "@herta/core-engine";
import {
  CHAIN_METADATA,
  CURATED_EVM_TOKENS,
  CURATED_SOLANA_TOKENS,
  DEFAULT_ONCHAIN_DUST_THRESHOLD,
  ERC20_BALANCE_OF_SELECTOR,
  EvmOnChainProvider,
  OnChainRpcError,
  SPL_TOKEN_PROGRAM_ID,
  SolanaOnChainProvider,
  encodeErc20BalanceOf,
  formatUnitsBigInt,
  isOnChainCacheFresh,
  parseLamports,
  parseUint256Hex,
  reconcileOnChainWithPortfolio,
  syncOnChainWallets,
  validateOnChainAddress,
  validateRpcUrl,
  type HttpTransport,
  type OnChainWalletSnapshot,
  type WatchWalletEntry,
} from "../src/index";

const VALID_EVM = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const VALID_SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const PRIVATE_KEY_64 = "4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const MNEMONIC_12 = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const MNEMONIC_24 = `${MNEMONIC_12} ${MNEMONIC_12}`;

describe("On-chain watch-only address & secret validation", () => {
  it("accepts valid EVM addresses across all supported EVM chains", () => {
    for (const chain of ["ethereum", "arbitrum", "base", "polygon", "optimism", "bsc"] as const) {
      const res = validateOnChainAddress(VALID_EVM, chain);
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.normalizedAddress).toBe(VALID_EVM);
    }
  });

  it("accepts valid Solana base58 addresses (32-44 chars)", () => {
    const res = validateOnChainAddress(VALID_SOL, "solana");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.normalizedAddress).toBe(VALID_SOL);
  });

  it("rejects 64-hex private keys with and without 0x prefix", () => {
    const bare = validateOnChainAddress(PRIVATE_KEY_64, "ethereum");
    expect(bare.ok).toBe(false);
    if (!bare.ok) {
      expect(bare.code).toBe("PRIVATE_KEY_DETECTED");
      expect(bare.reason).toMatch(/private key/i);
    }

    const prefixed = validateOnChainAddress(`0x${PRIVATE_KEY_64}`, "ethereum");
    expect(prefixed.ok).toBe(false);
    if (!prefixed.ok) expect(prefixed.code).toBe("PRIVATE_KEY_DETECTED");

    const solKey = validateOnChainAddress(PRIVATE_KEY_64, "solana");
    expect(solKey.ok).toBe(false);
    if (!solKey.ok) expect(solKey.code).toBe("PRIVATE_KEY_DETECTED");
  });

  it("rejects 12-word and 24-word mnemonic seed phrases", () => {
    for (const phrase of [MNEMONIC_12, MNEMONIC_24]) {
      const evmRes = validateOnChainAddress(phrase, "ethereum");
      expect(evmRes.ok).toBe(false);
      if (!evmRes.ok) {
        expect(evmRes.code).toBe("MNEMONIC_DETECTED");
        expect(evmRes.reason).toMatch(/mnemonic|seed phrase/i);
      }

      const solRes = validateOnChainAddress(phrase, "solana");
      expect(solRes.ok).toBe(false);
      if (!solRes.ok) expect(solRes.code).toBe("MNEMONIC_DETECTED");
    }
  });

  it("rejects malformed EVM and Solana addresses (including forbidden base58 chars 0, O, I, l)", () => {
    expect(validateOnChainAddress("0x1234", "ethereum").ok).toBe(false);
    expect(validateOnChainAddress("d8dA6BF26964aF9D7eEd9e03E53415D37aA96045", "ethereum").ok).toBe(false);
    expect(validateOnChainAddress("0xZZZZ6BF26964aF9D7eEd9e03E53415D37aA96045", "ethereum").ok).toBe(false);

    for (const badChar of ["0", "O", "I", "l"]) {
      const badSol = `${badChar}${"1".repeat(42)}`;
      const res = validateOnChainAddress(badSol, "solana");
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("INVALID_SOLANA_ADDRESS");
    }
    expect(validateOnChainAddress("1".repeat(31), "solana").ok).toBe(false);
    expect(validateOnChainAddress("1".repeat(45), "solana").ok).toBe(false);
  });

  it("validates optional BYOK RPC URLs as HTTPS", () => {
    expect(validateRpcUrl("").ok).toBe(true);
    expect(validateRpcUrl("https://eth-mainnet.g.alchemy.com/v2/key").ok).toBe(true);
    expect(validateRpcUrl("http://insecure-rpc.example.com").ok).toBe(false);
    expect(validateRpcUrl("not a url").ok).toBe(false);
  });
});

describe("Pure BigInt unit formatting and parsing", () => {
  it("formats wei (18), lamports (9), ERC20 (6), WBTC (8), and huge balances with zero precision loss", () => {
    expect(formatUnitsBigInt(0n, 18)).toBe("0");
    expect(formatUnitsBigInt(1_500_000_000_000_000_000n, 18)).toBe("1.5");
    expect(formatUnitsBigInt(1n, 18)).toBe("0.000000000000000001");
    expect(formatUnitsBigInt(2_345_000_000n, 9)).toBe("2.345");
    expect(formatUnitsBigInt(250_500_000n, 6)).toBe("250.5");
    expect(formatUnitsBigInt(123_456_789n, 8)).toBe("1.23456789");

    // Larger than Number.MAX_SAFE_INTEGER (9,007,199,254,740,991)
    const huge = 123456789012345678901234567890n;
    expect(formatUnitsBigInt(huge, 18)).toBe("123456789012.34567890123456789");
    expect(formatUnitsBigInt(huge, 18, 6)).toBe("123456789012.345678");
    expect(formatUnitsBigInt(1_000_000_000_000_000_001n, 18, 4)).toBe("1");
  });

  it("parses uint256 hex and lamports accurately", () => {
    expect(parseUint256Hex("0x0")).toBe(0n);
    expect(parseUint256Hex("0x")).toBe(0n);
    expect(parseUint256Hex("0x1bc16d674ec80000")).toBe(2_000_000_000_000_000_000n);
    expect(parseUint256Hex("0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")).toBe((1n << 256n) - 1n);
    expect(() => parseUint256Hex("not-hex")).toThrow();

    expect(parseLamports(1_500_000_000)).toBe(1_500_000_000n);
    expect(parseLamports("90071992547409931234")).toBe(90071992547409931234n);
  });
});

describe("EvmOnChainProvider", () => {
  it("encodes ERC-20 balanceOf ABI selector + 32-byte padded address", () => {
    const encoded = encodeErc20BalanceOf(VALID_EVM);
    expect(encoded).toBe(`${ERC20_BALANCE_OF_SELECTOR}000000000000000000000000d8da6bf26964af9d7eed9e03e53415d37aa96045`);
    expect(encoded.length).toBe(2 + 8 + 64);
  });

  it("fetches native ETH + ERC-20 balances and fails over to secondary RPC on primary failure", async () => {
    const usdcAddr = CURATED_EVM_TOKENS.ethereum.find((t) => t.symbol === "USDC")!.address;
    const customToken = {
      symbol: "LINK",
      name: "Chainlink",
      address: "0x514910771AF9Ca656af840dff83E8264EcF986CA",
      decimals: 18,
      isCustom: true,
    };
    const calls: { url: string; method: string; to?: string }[] = [];
    const primaryUrl = CHAIN_METADATA.ethereum.defaultRpcUrls[0];

    const transport: HttpTransport = async (url, init) => {
      const payload = JSON.parse(init?.body ?? "{}") as { method: string; params: unknown[] };
      const callObj = payload.method === "eth_call" ? (payload.params[0] as { to: string; data: string }) : undefined;
      calls.push({ url, method: payload.method, to: callObj?.to });

      if (url === primaryUrl) {
        return { ok: false, status: 429, text: async () => "rate limited" };
      }

      if (payload.method === "eth_getBalance") {
        // 1.5 ETH in wei
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x14d1120d7b160000" }),
        };
      }
      if (payload.method === "eth_call" && callObj) {
        expect(callObj.data).toBe(encodeErc20BalanceOf(VALID_EVM));
        if (callObj.to.toLowerCase() === usdcAddr.toLowerCase()) {
          // 1250.5 USDC (6 decimals) = 1250500000 = 0x4a891da0
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ jsonrpc: "2.0", id: 2, result: "0x000000000000000000000000000000000000000000000000000000004a891da0" }),
          };
        }
        if (callObj.to.toLowerCase() === customToken.address.toLowerCase()) {
          // 10 LINK (18 decimals) = 0x8ac7230489e80000
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ jsonrpc: "2.0", id: 3, result: "0x8ac7230489e80000" }),
          };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id: 4, result: "0x0" }) };
      }
      throw new Error(`Unexpected RPC method ${payload.method}`);
    };

    const provider = new EvmOnChainProvider({ transport, now: () => Date.parse("2026-12-08T10:00:00.000Z") });
    const entry: WatchWalletEntry = {
      id: "w-eth-1",
      label: "Main ETH",
      chain: "ethereum",
      address: VALID_EVM,
      trackedTokens: [customToken],
      lastSyncedAt: null,
    };

    const snapshot = await provider.fetchWalletBalances(entry);
    expect(snapshot.rpcEndpoint).toBe(CHAIN_METADATA.ethereum.defaultRpcUrls[1]);
    expect(snapshot.isStale).toBe(false);
    expect(calls.some((c) => c.url === primaryUrl)).toBe(true);

    const eth = snapshot.balances.find((b) => b.symbol === "ETH")!;
    expect(eth.formattedBalance).toBe("1.5");
    expect(eth.quantity).toBe(1.5);
    expect(eth.isNative).toBe(true);

    const usdc = snapshot.balances.find((b) => b.symbol === "USDC")!;
    expect(usdc.formattedBalance).toBe("1250.5");
    expect(usdc.quantity).toBe(1250.5);

    const link = snapshot.balances.find((b) => b.symbol === "LINK")!;
    expect(link.formattedBalance).toBe("10");
  });

  it("surfaces actionable TAURI_ALLOWLIST_BLOCKED error when BYOK host is rejected by Tauri scope", async () => {
    const transport: HttpTransport = async () => {
      throw new Error("url not allowed on the configured scope: https://custom-node.example.com");
    };
    const provider = new EvmOnChainProvider({
      transport,
      customRpcUrls: { ethereum: "https://custom-node.example.com" },
    });
    const entry: WatchWalletEntry = {
      id: "w-eth-byok",
      label: "BYOK ETH",
      chain: "ethereum",
      address: VALID_EVM,
      trackedTokens: [],
      lastSyncedAt: null,
    };
    await expect(provider.fetchWalletBalances(entry)).rejects.toMatchObject({
      name: "OnChainRpcError",
      code: "TAURI_ALLOWLIST_BLOCKED",
    });
  });
});

describe("SolanaOnChainProvider", () => {
  it("parses getBalance lamports and getTokenAccountsByOwner SPL jsonParsed accounts", async () => {
    const usdcMint = CURATED_SOLANA_TOKENS.find((t) => t.symbol === "USDC")!.address;
    const jitoMint = CURATED_SOLANA_TOKENS.find((t) => t.symbol === "JitoSOL")!.address;

    const transport: HttpTransport = async (_url, init) => {
      const payload = JSON.parse(init?.body ?? "{}") as { method: string; params: unknown[] };
      if (payload.method === "getBalance") {
        expect(payload.params[0]).toBe(VALID_SOL);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: 3_250_000_000 } }),
        };
      }
      if (payload.method === "getTokenAccountsByOwner") {
        expect(payload.params[1]).toEqual({ programId: SPL_TOKEN_PROGRAM_ID });
        expect(payload.params[2]).toMatchObject({ encoding: "jsonParsed" });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            result: {
              value: [
                {
                  account: {
                    data: {
                      parsed: {
                        info: {
                          mint: usdcMint,
                          tokenAmount: { amount: "500250000", decimals: 6 },
                        },
                      },
                    },
                  },
                },
                {
                  account: {
                    data: {
                      parsed: {
                        info: {
                          mint: usdcMint,
                          tokenAmount: { amount: "100000000", decimals: 6 },
                        },
                      },
                    },
                  },
                },
                {
                  account: {
                    data: {
                      parsed: {
                        info: {
                          mint: jitoMint,
                          tokenAmount: { amount: "2000000000", decimals: 9 },
                        },
                      },
                    },
                  },
                },
              ],
            },
          }),
        };
      }
      throw new Error(`Unexpected Solana RPC method ${payload.method}`);
    };

    const provider = new SolanaOnChainProvider({ transport, now: () => Date.parse("2026-12-08T10:00:00.000Z") });
    const entry: WatchWalletEntry = {
      id: "w-sol-1",
      label: "Solana Main",
      chain: "solana",
      address: VALID_SOL,
      trackedTokens: [],
      lastSyncedAt: null,
    };

    const snapshot = await provider.fetchWalletBalances(entry);
    const sol = snapshot.balances.find((b) => b.symbol === "SOL")!;
    expect(sol.formattedBalance).toBe("3.25");
    expect(sol.isNative).toBe(true);

    // Aggregated two USDC accounts: 500.25 + 100 = 600.25
    const usdc = snapshot.balances.find((b) => b.symbol === "USDC")!;
    expect(usdc.formattedBalance).toBe("600.25");

    const jito = snapshot.balances.find((b) => b.symbol === "JitoSOL")!;
    expect(jito.formattedBalance).toBe("2");
  });
});

describe("On-chain sync caching and offline stale fallback", () => {
  it("reuses fresh cached snapshots when force is false and falls back to stale cache when offline", async () => {
    let calls = 0;
    const transport: HttpTransport = async () => {
      calls += 1;
      throw new Error("offline");
    };
    const entry: WatchWalletEntry = {
      id: "w-sol-1",
      label: "Solana Main",
      chain: "solana",
      address: VALID_SOL,
      trackedTokens: [],
      lastSyncedAt: "2026-12-08T10:00:00.000Z",
    };
    const cached: OnChainWalletSnapshot = {
      watchId: "w-sol-1",
      chain: "solana",
      address: VALID_SOL,
      label: "Solana Main",
      balances: [
        {
          symbol: "SOL",
          name: "Solana",
          chain: "solana",
          isNative: true,
          contractAddress: null,
          decimals: 9,
          rawBalance: "2000000000",
          formattedBalance: "2",
          quantity: 2,
        },
      ],
      fetchedAt: "2026-12-08T10:00:00.000Z",
      rpcEndpoint: "https://api.mainnet-beta.solana.com",
      isStale: false,
    };

    const withinTtl = new Date("2026-12-08T10:00:30.000Z");
    expect(isOnChainCacheFresh(cached, withinTtl, 60_000)).toBe(true);

    // Repeated navigation within TTL reads cache without network calls
    const cachedResult = await syncOnChainWallets([entry], [cached], {
      transport,
      force: false,
      now: () => withinTtl,
    });
    expect(calls).toBe(0);
    expect(cachedResult.snapshots[0].isStale).toBe(false);
    expect(cachedResult.snapshots[0].balances[0].quantity).toBe(2);

    // Forced refresh while offline preserves cached balances marked stale
    const offlineResult = await syncOnChainWallets([entry], [cached], {
      transport,
      force: true,
      now: () => new Date("2026-12-08T10:05:00.000Z"),
    });
    expect(calls).toBeGreaterThan(0);
    expect(offlineResult.snapshots[0].isStale).toBe(true);
    expect(offlineResult.snapshots[0].balances[0].quantity).toBe(2);
    expect(offlineResult.errors).toHaveLength(1);
  });
});

describe("Pure deterministic on-chain reconciliation", () => {
  it("classifies MATCHED (with dust threshold), DRIFT_POSITIVE, DRIFT_NEGATIVE, and UNTRACKED_ASSET", () => {
    const snap = buildCleanSnapshot();
    const ethAsset: Asset = {
      id: "ast-eth",
      symbol: "ETH",
      name: "Ethereum",
      assetClass: "CRYPTO",
      currencyCode: "IDR",
      hlcTimestamp: "2026-12-01T00:00:00.000Z-0001-d",
      deviceId: "d",
      deletedAt: null,
    };
    const solAsset: Asset = {
      id: "ast-sol",
      symbol: "SOL",
      name: "Solana",
      assetClass: "CRYPTO",
      currencyCode: "IDR",
      hlcTimestamp: "2026-12-01T00:00:00.000Z-0002-d",
      deviceId: "d",
      deletedAt: null,
    };
    const usdcAsset: Asset = {
      id: "ast-usdc",
      symbol: "USDC",
      name: "USD Coin",
      assetClass: "CRYPTO",
      currencyCode: "IDR",
      hlcTimestamp: "2026-12-01T00:00:00.000Z-0003-d",
      deviceId: "d",
      deletedAt: null,
    };
    const trades: AssetTrade[] = [
      {
        id: "t1",
        assetId: "ast-eth",
        walletId: "wal-crypto",
        tradeSide: "BUY",
        quantity: 1.0,
        pricePerUnit: 50_000_000,
        feeAmount: 0,
        costBasisDelta: 50_000_000,
        realizedPnl: 0,
        hlcTimestamp: "2026-12-01T00:00:00.000Z-0004-d",
        deviceId: "d",
        deletedAt: null,
      },
      {
        id: "t2",
        assetId: "ast-sol",
        walletId: "wal-crypto",
        tradeSide: "BUY",
        quantity: 5.0,
        pricePerUnit: 3_000_000,
        feeAmount: 0,
        costBasisDelta: 15_000_000,
        realizedPnl: 0,
        hlcTimestamp: "2026-12-01T00:00:00.000Z-0005-d",
        deviceId: "d",
        deletedAt: null,
      },
      {
        id: "t3",
        assetId: "ast-usdc",
        walletId: "wal-crypto",
        tradeSide: "BUY",
        quantity: 100.0,
        pricePerUnit: 16_000,
        feeAmount: 0,
        costBasisDelta: 1_600_000,
        realizedPnl: 0,
        hlcTimestamp: "2026-12-01T00:00:00.000Z-0006-d",
        deviceId: "d",
        deletedAt: null,
      },
    ];
    const marketPrices: MarketPrice[] = [
      {
        symbol: "ETH",
        key: "CRYPTO:ETH/IDR",
        assetClass: "CRYPTO",
        price: 55_000_000,
        priceInBase: 55_000_000,
        currencyCode: "IDR",
        updatedAt: "2026-12-08T00:00:00.000Z",
      },
    ];
    snap.assets = [ethAsset, solAsset, usdcAsset];
    snap.assetTrades = trades;
    snap.marketPrices = marketPrices;

    const portfolio = computePortfolio(buildSnapshotIndex(snap));

    const onChainSnapshots: OnChainWalletSnapshot[] = [
      {
        watchId: "w-eth",
        chain: "ethereum",
        address: VALID_EVM,
        label: "Main ETH",
        linkedWalletId: "wal-crypto",
        fetchedAt: "2026-12-08T10:00:00.000Z",
        rpcEndpoint: "https://ethereum-rpc.publicnode.com",
        isStale: false,
        balances: [
          // ETH: 1.5 on-chain vs 1.0 ledger -> DRIFT_POSITIVE (+0.5)
          { symbol: "ETH", name: "Ethereum", chain: "ethereum", isNative: true, contractAddress: null, decimals: 18, rawBalance: "1500000000000000000", formattedBalance: "1.5", quantity: 1.5 },
          // USDC: 100 + 5e-10 vs 100 ledger -> within default 1e-9 dust -> MATCHED
          { symbol: "USDC", name: "USD Coin", chain: "ethereum", isNative: false, contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6, rawBalance: "100000000", formattedBalance: "100.0000000005", quantity: 100 + 5e-10 },
        ],
      },
      {
        watchId: "w-sol",
        chain: "solana",
        address: VALID_SOL,
        label: "Main SOL",
        linkedWalletId: "wal-crypto",
        fetchedAt: "2026-12-08T10:00:00.000Z",
        rpcEndpoint: "https://api.mainnet-beta.solana.com",
        isStale: false,
        balances: [
          // SOL: 3.0 on-chain vs 5.0 ledger -> DRIFT_NEGATIVE (-2.0)
          { symbol: "SOL", name: "Solana", chain: "solana", isNative: true, contractAddress: null, decimals: 9, rawBalance: "3000000000", formattedBalance: "3", quantity: 3.0 },
          // JitoSOL: not in assets -> UNTRACKED_ASSET
          { symbol: "JitoSOL", name: "Jito Staked SOL", chain: "solana", isNative: false, contractAddress: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", decimals: 9, rawBalance: "2500000000", formattedBalance: "2.5", quantity: 2.5 },
        ],
      },
    ];

    expect(DEFAULT_ONCHAIN_DUST_THRESHOLD).toBe(1e-9);
    const rows = reconcileOnChainWithPortfolio({
      snapshots: onChainSnapshots,
      portfolio,
      assets: snap.assets,
      marketPrices: snap.marketPrices,
    });

    const eth = rows.find((r) => r.symbol === "ETH")!;
    expect(eth.status).toBe("DRIFT_POSITIVE");
    expect(eth.deltaQty).toBeCloseTo(0.5, 9);
    expect(eth.suggestedSide).toBe("BUY");
    expect(eth.cachedUnitPriceBase).toBe(55_000_000);

    const sol = rows.find((r) => r.symbol === "SOL")!;
    expect(sol.status).toBe("DRIFT_NEGATIVE");
    expect(sol.deltaQty).toBeCloseTo(-2.0, 9);
    expect(sol.suggestedSide).toBe("SELL");

    const usdc = rows.find((r) => r.symbol === "USDC")!;
    expect(usdc.status).toBe("MATCHED");
    expect(usdc.suggestedSide).toBeNull();

    const jito = rows.find((r) => r.symbol === "JITOSOL")!;
    expect(jito.status).toBe("UNTRACKED_ASSET");
    expect(jito.matchedAssetId).toBeNull();
    expect(jito.onChainQty).toBe(2.5);
    expect(jito.ledgerQty).toBe(0);
    expect(jito.suggestedSide).toBe("BUY");
  });
});
