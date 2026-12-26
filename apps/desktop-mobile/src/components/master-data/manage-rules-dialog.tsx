import { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from "lucide-react";
import type { AutoCategorizationRule, RuleMatchType } from "@herta/core-engine";
import { useHerTa } from "@/lib/store";
import { matchRule } from "@/lib/rules";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type Draft = { id?: string; pattern: string; categoryId: string; matchType: RuleMatchType; active: boolean };

const MATCH_TYPES: { value: RuleMatchType; label: string }[] = [
  { value: "contains", label: "Contains" },
  { value: "startsWith", label: "Starts with" },
  { value: "exact", label: "Exact match" },
  { value: "regex", label: "Regex" },
];

export function ManageRulesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const rules = useHerTa((s) => s.rules);
  const categories = useHerTa((s) => s.categories);
  const saveRule = useHerTa((s) => s.saveRule);
  const deleteRule = useHerTa((s) => s.deleteRule);
  const toggleRule = useHerTa((s) => s.toggleRule);
  const reorderRule = useHerTa((s) => s.reorderRule);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [testText, setTestText] = useState("");

  const ordered = useMemo(() => [...rules].sort((a, b) => a.priority - b.priority), [rules]);
  const nameOf = (id: string) => categories.find((c) => c.id === id)?.label ?? "Unknown category";
  const match = useMemo(() => matchRule(testText, ordered), [testText, ordered]);

  const startEdit = (rule: AutoCategorizationRule) =>
    setDraft({
      id: rule.id,
      pattern: rule.pattern,
      categoryId: rule.categoryId,
      matchType: rule.matchType ?? "contains",
      active: rule.active ?? true,
    });

  const saveDraft = () => {
    if (!draft?.pattern.trim() || !draft.categoryId) return;
    saveRule({
      ...(draft.id ? { id: draft.id } : {}),
      pattern: draft.pattern.trim(),
      categoryId: draft.categoryId,
      matchType: draft.matchType,
      active: draft.active,
    } as Omit<AutoCategorizationRule, "id" | "priority"> & { id?: string });
    setDraft(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Auto-Categorization Rules</DialogTitle>
          <DialogDescription>First matching active rule wins. Higher rules run first.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {draft && (
            <div className="space-y-3 rounded-md border border-border bg-muted/40 p-3">
              <div className="label-mono">{draft.id ? "Edit rule" : "New rule"}</div>
              <div className="grid grid-cols-[140px_1fr] gap-3">
                <div className="space-y-1.5">
                  <div className="text-xs text-muted-foreground">Match Type</div>
                  <Select value={draft.matchType} onValueChange={(matchType) => setDraft({ ...draft, matchType: matchType as RuleMatchType })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {MATCH_TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <div className="text-xs text-muted-foreground">Keyword / Pattern</div>
                  <Input value={draft.pattern} onChange={(e) => setDraft({ ...draft, pattern: e.target.value })} placeholder="e.g. GRAB" />
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground">Target Category</div>
                <Select value={draft.categoryId} onValueChange={(categoryId) => setDraft({ ...draft, categoryId })}>
                  <SelectTrigger><SelectValue placeholder="Select a category" /></SelectTrigger>
                  <SelectContent>
                    {categories.map((category) => <SelectItem key={category.id} value={category.id}>{category.label ?? category.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm">Active</span>
                <Switch checked={draft.active} onCheckedChange={(active) => setDraft({ ...draft, active })} />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
                <Button size="sm" disabled={!draft.pattern.trim() || !draft.categoryId} onClick={saveDraft}>Save Rule</Button>
              </div>
            </div>
          )}

          <div className="divide-y divide-border rounded-md border border-border bg-background">
            {ordered.map((rule, i) => (
              <div key={rule.id} className={cn("flex items-center gap-2 px-3 py-2", rule.active === false && "opacity-50")}>
                <span className="num w-4 shrink-0 text-center text-[11px] text-muted-foreground">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="num truncate text-sm">{rule.pattern}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {MATCH_TYPES.find((t) => t.value === (rule.matchType ?? "contains"))?.label} · {nameOf(rule.categoryId)}
                  </div>
                </div>
                <Switch checked={rule.active !== false} onCheckedChange={() => toggleRule(rule.id)} aria-label={`Active ${rule.pattern}`} />
                <button
                  type="button"
                  aria-label={`Move ${rule.pattern} up`}
                  disabled={i === 0}
                  onClick={() => reorderRule(rule.id, ordered[i - 1].id)}
                  className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ChevronUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label={`Move ${rule.pattern} down`}
                  disabled={i === ordered.length - 1}
                  onClick={() => reorderRule(rule.id, ordered[i + 1].id)}
                  className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed disabled:opacity-30"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label={`Edit ${rule.pattern}`} onClick={() => startEdit(rule)} className="cursor-pointer text-muted-foreground">
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button type="button" aria-label={`Delete ${rule.pattern}`} onClick={() => deleteRule(rule.id)} className="cursor-pointer text-muted-foreground">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setDraft({ pattern: "", categoryId: categories[0]?.id ?? "", matchType: "contains", active: true })}
          >
            <Plus className="h-3.5 w-3.5" /> Add rule
          </Button>

          <div className="space-y-2 border-t border-border pt-3">
            <div className="label-mono">Test Rule Matching</div>
            <Input value={testText} onChange={(e) => setTestText(e.target.value)} placeholder="e.g. GRAB* TRIP JAKARTA" aria-label="Test rule matching" />
            <div className="rounded-md border border-border bg-muted/40 p-3 text-xs">
              {testText.trim() ? (
                match ? (
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Matches “{match.pattern}” →</span>
                    <span className="font-medium text-foreground">{nameOf(match.categoryId)}</span>
                  </div>
                ) : (
                  <span className="text-muted-foreground">No matching rule — category stays as entered.</span>
                )
              ) : (
                <span className="text-muted-foreground">Type a description to preview the assigned category.</span>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
