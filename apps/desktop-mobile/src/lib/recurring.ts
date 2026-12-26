import type { RecurringTemplate } from "@herta/core-engine";

export type ScheduleFrequency = "weekly" | "biweekly" | "monthly" | "quarterly" | "yearly";

export const FREQUENCIES: { value: ScheduleFrequency; label: string }[] = [
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Bi-weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "yearly", label: "Yearly" },
];

/** The seed ledger is dated Dec 2025, so KPIs and the date picker use that anchor. */
export const DEMO_TODAY = "2025-12-21";

export function scheduleFrequency(rule: RecurringTemplate): ScheduleFrequency {
  const raw = String(rule.frequency ?? "").toLowerCase();
  if (["weekly", "biweekly", "monthly", "quarterly", "yearly"].includes(raw)) return raw as ScheduleFrequency;
  if (rule.everyMonths === 12) return "yearly";
  if (rule.everyMonths === 3) return "quarterly";
  return "monthly";
}

export function monthlyFactor(frequency: ScheduleFrequency): number {
  switch (frequency) {
    case "weekly": return 4.33;
    case "biweekly": return 2.17;
    case "quarterly": return 1 / 3;
    case "yearly": return 1 / 12;
    default: return 1;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

function formatISO(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addCalendarMonths(iso: string, months: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(year, month - 1 + months, 1);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return formatISO(date);
}

export function advanceDue(iso: string, frequency: ScheduleFrequency, everyMonths = 1): string {
  const date = new Date(`${iso}T00:00:00`);
  if (frequency === "weekly" || frequency === "biweekly") {
    date.setDate(date.getDate() + (frequency === "weekly" ? 7 : 14));
    return formatISO(date);
  }
  const months = frequency === "quarterly" ? 3 : frequency === "yearly" ? 12 : everyMonths || 1;
  return addCalendarMonths(iso, months);
}

export function monthsForFrequency(frequency: ScheduleFrequency): number {
  switch (frequency) {
    case "quarterly": return 3;
    case "yearly": return 12;
    default: return 1;
  }
}

export function isUpcoming(iso: string): boolean {
  const due = new Date(`${iso}T00:00:00`).getTime();
  const anchor = new Date(`${DEMO_TODAY}T00:00:00`).getTime();
  return due >= anchor && due <= anchor + 7 * 24 * 60 * 60 * 1000;
}

export function formatDueDate(iso: string, locale: "en" | "id"): string {
  return new Intl.DateTimeFormat(locale === "id" ? "id-ID" : "en-US", { day: "2-digit", month: "short" }).format(new Date(`${iso}T00:00:00`));
}
