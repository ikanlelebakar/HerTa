import { cn } from "@/lib/utils";

/** Shared placeholder for an empty collection, with a bilingual prompt. */
export function EmptyState({ title, className }: { title: string; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-12 text-center", className)}>
      <p className="max-w-sm text-sm text-muted-foreground">{title}</p>
    </div>
  );
}
