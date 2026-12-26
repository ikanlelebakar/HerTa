import {
  ChartCandlestick,
  Bitcoin,
  Coins,
  ScrollText,
  ChartPie,
  Banknote,
  Building2,
  Handshake,
  ShieldCheck,
  Boxes,
  Gem,
  Briefcase,
  Layers,
  ChartLine,
  Vault,
  PiggyBank,
  Rocket,
  Globe,
  CircleDollarSign,
  Palette,
  Watch,
  Crown,
  Trees,
  Zap,
  type LucideIcon,
} from "lucide-react";

export type AssetClassIconKey =
  | "stocks"
  | "crypto"
  | "gold"
  | "bonds"
  | "funds"
  | "cash"
  | "reits"
  | "p2p"
  | "pension"
  | "commodities"
  | "collections"
  | "privateEquity"
  | "etfs"
  | "derivatives"
  | "vault"
  | "emergencyFund"
  | "startups"
  | "forex"
  | "moneyMarket"
  | "fineArt"
  | "luxuryWatches"
  | "royalties"
  | "land"
  | "energy";

export const assetClassIcons: Record<AssetClassIconKey, LucideIcon> = {
  stocks: ChartCandlestick,
  crypto: Bitcoin,
  gold: Coins,
  bonds: ScrollText,
  funds: ChartPie,
  cash: Banknote,
  reits: Building2,
  p2p: Handshake,
  pension: ShieldCheck,
  commodities: Boxes,
  collections: Gem,
  privateEquity: Briefcase,
  etfs: Layers,
  derivatives: ChartLine,
  vault: Vault,
  emergencyFund: PiggyBank,
  startups: Rocket,
  forex: Globe,
  moneyMarket: CircleDollarSign,
  fineArt: Palette,
  luxuryWatches: Watch,
  royalties: Crown,
  land: Trees,
  energy: Zap,
};

export const assetClassIconLabels: Record<AssetClassIconKey, string> = {
  stocks: "Stocks (IDX & US)",
  crypto: "Crypto",
  gold: "Gold & Metals",
  bonds: "Bonds & Sukuk",
  funds: "Mutual Funds",
  cash: "Cash & Deposits",
  reits: "REITs & Property",
  p2p: "P2P Lending",
  pension: "Pension & Retirement",
  commodities: "Commodities",
  collections: "Collections",
  privateEquity: "Private Equity / Business",
  etfs: "ETFs / Index Funds",
  derivatives: "Derivatives / Market Trackers",
  vault: "Vault / Custody",
  emergencyFund: "Emergency Fund / Term Savings",
  startups: "Startups / Venture Capital",
  forex: "Forex / Global Markets",
  moneyMarket: "Money Market / Stablecoins",
  fineArt: "Fine Art & Collectibles",
  luxuryWatches: "Luxury Watches",
  royalties: "Royalties / Intellectual Property",
  land: "Land & Agribusiness",
  energy: "Energy & Infrastructure",
};

export const ASSET_CLASS_ICON_KEYS = Object.keys(assetClassIcons) as AssetClassIconKey[];

export function assetClassIcon(key: string): LucideIcon {
  return assetClassIcons[key as AssetClassIconKey] ?? Boxes;
}
