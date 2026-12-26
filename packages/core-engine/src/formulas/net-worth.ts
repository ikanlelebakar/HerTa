import type { FinanceSnapshotIndex } from "./snapshot";
import { isLiability, walletBaseBalance } from "./snapshot";
import type { PortfolioSummary } from "./portfolio";

/** Net worth derived from ledger balances plus live asset market values. */
export function computeNetWorthNow(index: FinanceSnapshotIndex, portfolio: PortfolioSummary): { assets: number; liabilities: number; net: number } {
  let assets = 0;
  let liabilities = 0;
  for (const wallet of index.walletsById.values()) {
    if (wallet.isArchived || !wallet.includeInNetWorth) continue;
    const balance = walletBaseBalance(index, wallet.id);
    if (isLiability(index, wallet.id)) liabilities -= balance;
    else assets += balance;
  }
  assets += portfolio.marketValue;
  return { assets, liabilities, net: assets - liabilities };
}
