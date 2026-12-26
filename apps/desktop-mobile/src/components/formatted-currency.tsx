import { useCurrencyFormat } from "@/lib/currency-format";
import { useHerTa } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export function FormattedCurrency({
  amount,
  notation = "standard",
  showSign = false,
  className,
}: {
  amount: number;
  notation?: "compact" | "standard";
  showSign?: boolean;
  className?: string;
}) {
  const { formatCurrency } = useCurrencyFormat();
  const locale = useHerTa((s) => s.locale);
  const value = (
    <span tabIndex={notation === "compact" ? 0 : undefined} className={cn("num whitespace-nowrap tabular-nums", className)}>
      {formatCurrency(amount, { notation, showSign, locale })}
    </span>
  );

  if (notation !== "compact") return value;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{value}</TooltipTrigger>
      <TooltipContent>{formatCurrency(amount, { locale })}</TooltipContent>
    </Tooltip>
  );
}
