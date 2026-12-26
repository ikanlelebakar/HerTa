import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ReactNode } from "react";
import { useHerTa } from "@/lib/store";
import { useCurrencyFormat } from "@/lib/currency-format";

const gray = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

const tooltipStyle = {
  background: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  fontSize: 12,
  fontFamily: "var(--font-mono)",
  color: "var(--foreground)",
};

export function NetWorthChart({ data }: { data: { date: string; label: string; net: number; cash?: number }[] }) {
  const { formatCurrency } = useCurrencyFormat();
  const locale = useHerTa((s) => s.locale);
  return (
    <ResponsiveContainer width="100%" height={280}>
      <AreaChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="netFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.22} />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.04} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="0" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={40} />
        <YAxis hide domain={["dataMin - 200000000", "dataMax + 200000000"]} />
        <Tooltip
          contentStyle={tooltipStyle}
          formatter={(v: number) => formatCurrency(v, { notation: "compact", locale })}
          labelFormatter={(l: string) => l}
        />
        <Area type="monotone" dataKey="net" stroke="var(--chart-1)" strokeWidth={2.5} fill="url(#netFill)" dot={data.length === 1} />
        <Area type="monotone" dataKey="cash" stroke="var(--chart-3)" strokeWidth={1.5} fill="transparent" strokeDasharray="3 3" dot={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function AllocationDonut({ data, centerLabel, centerValue }: { data: { name: string; value: number; pct: number }[]; centerLabel: string; centerValue: ReactNode }) {
  const { formatCurrency } = useCurrencyFormat();
  const locale = useHerTa((s) => s.locale);
  const total = data.reduce((sum, d) => sum + d.value, 0);
  return (
    <div className="flex items-center gap-4">
      <div className="relative h-[132px] w-[132px] shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={data} dataKey="value" innerRadius={56} outerRadius={66} paddingAngle={2} stroke="var(--card)" strokeWidth={2}>
              {data.map((_, i) => (
                <Cell key={i} fill={gray[i % gray.length]} />
              ))}
            </Pie>
            <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => formatCurrency(v, { notation: "compact", locale })} />
          </PieChart>
        </ResponsiveContainer>
        {total === 0 ? (
          <svg viewBox="0 0 132 132" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            <circle cx="66" cy="66" r="54" fill="none" stroke="var(--border)" strokeWidth="20" />
          </svg>
        ) : null}
        <div className="pointer-events-none absolute inset-0 flex w-full flex-col items-center justify-center gap-0.5 px-4 text-center">
          <span className="label-mono text-[10px] uppercase tracking-wider text-muted-foreground">{centerLabel}</span>
          <span className="num max-w-[100px] whitespace-nowrap text-[15px] font-semibold leading-tight tracking-tight tabular-nums">{centerValue}</span>
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        {data.map((d, i) => (
          <div key={d.name} className="flex items-center gap-2 text-xs">
            <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: gray[i % gray.length] }} />
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{d.name}</span>
            <span className="num text-muted-foreground">{d.pct}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function IncomeExpenseChart({ data }: { data: { label: string; income: number; expense: number }[] }) {
  const { formatCurrency } = useCurrencyFormat();
  const locale = useHerTa((s) => s.locale);
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} barGap={6} margin={{ top: 12, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="label" tickLine={false} axisLine={false} />
        <YAxis hide />
        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => formatCurrency(v, { notation: "compact", locale })} />
        <Bar dataKey="income" fill="var(--chart-1)" radius={[3, 3, 0, 0]} maxBarSize={26} />
        <Bar dataKey="expense" fill="var(--chart-4)" radius={[3, 3, 0, 0]} maxBarSize={26} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function SavingsTrendChart({ data, target }: { data: { month: string; rate: number }[]; target: number }) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <LineChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="month" tickLine={false} axisLine={false} />
        <YAxis hide domain={[0, "dataMax + 0.1"]} />
        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => `${(v * 100).toFixed(1)}%`} />
        <Line type="monotone" dataKey="rate" stroke="var(--chart-1)" strokeWidth={2.5} dot={false} />
        <Line type="monotone" dataKey={() => target} stroke="var(--chart-3)" strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function DebtProjectionChart({ avalanche, snowball }: { avalanche: { month: string; balance: number }[]; snowball: { month: string; balance: number }[] }) {
  const { formatCurrency } = useCurrencyFormat();
  const locale = useHerTa((s) => s.locale);
  const len = Math.max(avalanche.length, snowball.length);
  const data = Array.from({ length: len }, (_, i) => ({
    month: avalanche[i]?.month ?? snowball[i]?.month ?? "",
    avalanche: avalanche[i]?.balance ?? 0,
    snowball: snowball[i]?.balance ?? 0,
  }));
  return (
    <ResponsiveContainer width="100%" height={300}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="avFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.25} />
            <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0.03} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="month" tickLine={false} axisLine={false} interval={Math.max(0, Math.floor(len / 6) - 1)} />
        <YAxis hide />
        <Tooltip contentStyle={tooltipStyle} formatter={(v: number) => formatCurrency(v, { notation: "compact", locale })} />
        <Area type="monotone" dataKey="avalanche" stroke="var(--chart-1)" strokeWidth={2.5} fill="url(#avFill)" dot={false} />
        <Area type="monotone" dataKey="snowball" stroke="var(--chart-3)" strokeWidth={1.8} fill="transparent" dot={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function MiniSparkline({ data }: { data: number[] }) {
  const chart = data.map((v, i) => ({ i, v }));
  return (
    <ResponsiveContainer width="100%" height={44}>
      <LineChart data={chart} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
        <Line type="monotone" dataKey="v" stroke="var(--chart-1)" strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

export { Legend };
