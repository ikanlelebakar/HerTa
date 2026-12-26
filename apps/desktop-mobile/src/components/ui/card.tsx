import * as React from "react";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div data-card className={cn("rounded-lg border border-border bg-card text-card-foreground", className)} {...props} />;
}

export function CardHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex flex-col gap-1 px-5 pt-5 pb-3", className)} {...props} />;
}

export function CardTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn("text-sm font-semibold leading-none tracking-tight", className)} {...props} />;
}

export function CardDescription({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-xs text-muted-foreground", className)} {...props} />;
}

export function CardContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("px-5 pb-5 pt-3", className)} {...props} />;
}

export function CardFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex items-center px-5 pb-5 pt-3", className)} {...props} />;
}

/** Metric KPI card — mono uppercase label, large tabular figure, delta line. */
export function StatCard({
  label,
  value,
  hint,
  className,
  children,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      data-stat-card
      className={cn(
        "@container flex min-w-0 flex-col justify-between overflow-hidden rounded-lg border border-border bg-card px-4 py-4",
        className,
      )}
    >
      <div className="label-mono">{label}</div>
      <div className="mt-2 min-w-0">
        <div className="flex min-w-0 items-baseline gap-2">
          <span
            data-stat-value
            className="num block max-w-full truncate whitespace-nowrap text-[clamp(0.95rem,10.5cqi,1.5rem)] font-medium leading-tight tracking-tight"
          >
            {value}
          </span>
          {children}
        </div>
        {hint ? <div className="mt-1.5 text-xs text-muted-foreground">{hint}</div> : null}
      </div>
    </div>
  );
}
