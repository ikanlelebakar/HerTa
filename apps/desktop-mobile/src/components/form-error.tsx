import { cn } from "@/lib/utils";

/** Inline validation feedback inside forms and modals; monochrome tokens only. */
export function FormError({ message, className }: { message?: string | null; className?: string }) {
  if (!message) return null;
  return (
    <div role="alert" className={cn("rounded-md border border-border bg-muted/60 px-3 py-2 text-xs leading-relaxed text-foreground", className)}>
      {message}
    </div>
  );
}
