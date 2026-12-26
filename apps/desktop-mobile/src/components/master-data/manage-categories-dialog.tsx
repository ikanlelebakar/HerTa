import { useState } from "react";
import { ChevronDown, ChevronUp, GripVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { useHerTa } from "@/lib/store";
import { cn } from "@/lib/utils";
import { CATEGORY_ICON_KEYS, CATEGORY_ICON_LABELS, CATEGORY_ICON_MAP, getCategoryIcon, pickerIconKey } from "@/lib/category-icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const RESERVED_IDS = ["cat-income"];

type Draft = { id?: string; name: string; groupId: string; icon: string; rollover: boolean };

export function ManageCategoriesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const categoryGroups = useHerTa((s) => s.categoryGroups);
  const categories = useHerTa((s) => s.categories);
  const wallets = useHerTa((s) => s.wallets);
  const addCategoryGroup = useHerTa((s) => s.addCategoryGroup);
  const renameCategoryGroup = useHerTa((s) => s.renameCategoryGroup);
  const deleteCategoryGroup = useHerTa((s) => s.deleteCategoryGroup);
  const addCategory = useHerTa((s) => s.addCategory);
  const updateCategory = useHerTa((s) => s.updateCategory);
  const deleteCategory = useHerTa((s) => s.deleteCategory);
  const reorderCategory = useHerTa((s) => s.reorderCategory);

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(categoryGroups.map((g) => g.id)));
  const [newGroupName, setNewGroupName] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);

  const toggleGroup = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const startAdd = (groupId: string) =>
    setDraft({ name: "", groupId, icon: "home", rollover: false });

  const startEdit = (id: string) => {
    const category = categories.find((c) => c.id === id);
    if (category) setDraft({ id, name: category.name, groupId: category.groupId, icon: pickerIconKey(category), rollover: category.rollover });
  };

  const saveDraft = () => {
    if (!draft?.name.trim()) return;
    if (draft.id) updateCategory(draft.id, { name: draft.name.trim(), groupId: draft.groupId, icon: draft.icon, rollover: draft.rollover });
    else addCategory({ name: draft.name, groupId: draft.groupId, icon: draft.icon, rollover: draft.rollover });
    setDraft(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Manage Categories</DialogTitle>
          <DialogDescription>Envelope groups and categories are shared across Budget, Transactions and Import.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {draft && (
            <div className="space-y-3 rounded-md border border-border bg-muted/40 p-3">
              <div className="label-mono">{draft.id ? "Edit category" : "New category"}</div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <div className="text-xs text-muted-foreground">Category Name</div>
                  <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Coffee" />
                </div>
                <div className="space-y-1.5">
                  <div className="text-xs text-muted-foreground">Envelope Group</div>
                  <Select value={draft.groupId} onValueChange={(groupId) => setDraft({ ...draft, groupId })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {categoryGroups.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground">Icon</div>
                <div className="grid grid-cols-12 gap-2">
                  {CATEGORY_ICON_KEYS.map((key) => {
                    const Icon = CATEGORY_ICON_MAP[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        title={CATEGORY_ICON_LABELS[key]}
                        aria-label={CATEGORY_ICON_LABELS[key]}
                        aria-pressed={draft.icon === key}
                        onClick={() => setDraft({ ...draft, icon: key })}
                        className={cn(
                          "flex size-8 cursor-pointer items-center justify-center rounded-md border border-border bg-background",
                          draft.icon === key && "border-foreground bg-muted ring-2 ring-foreground",
                        )}
                      >
                        <Icon size={16} className="shrink-0 text-foreground" strokeWidth={1.75} />
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm">Rollover Unused Balance</div>
                  <div className="text-[11px] text-muted-foreground">Carry surplus into the next month.</div>
                </div>
                <Switch checked={draft.rollover} onCheckedChange={(rollover) => setDraft({ ...draft, rollover })} />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
                <Button size="sm" disabled={!draft.name.trim()} onClick={saveDraft}>Save Category</Button>
              </div>
            </div>
          )}

          {categoryGroups.map((group) => {
            const rows = categories.filter((c) => c.groupId === group.id);
            const isOpen = expanded.has(group.id);
            return (
              <div key={group.id} className="rounded-md border border-border bg-background">
                <div className="flex items-center gap-2 px-3 py-2">
                  <button
                    type="button"
                    aria-label={`${isOpen ? "Collapse" : "Expand"} ${group.name}`}
                    onClick={() => toggleGroup(group.id)}
                    className="cursor-pointer text-muted-foreground"
                  >
                    {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                  </button>
                  <Input
                    value={group.name}
                    onChange={(e) => renameCategoryGroup(group.id, e.target.value)}
                    aria-label={`Group name ${group.name}`}
                    className="h-8 flex-1 border-transparent bg-transparent px-1 text-sm font-semibold focus-visible:ring-1"
                  />
                  <span className="num text-[11px] text-muted-foreground">{rows.length}</span>
                  <button
                    type="button"
                    title={rows.length ? "Remove all categories before deleting this group" : "Delete group"}
                    aria-label={`Delete group ${group.name}`}
                    disabled={rows.length > 0}
                    onClick={() => deleteCategoryGroup(group.id)}
                    className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                {isOpen && (
                  <div className="space-y-1 border-t border-border px-3 py-2">
                    {rows.map((category, i) => {
                      const Icon = getCategoryIcon(category);
                      // System-managed bill envelopes stay locked while their linked wallet is active.
                      const reserved = RESERVED_IDS.includes(category.id)
                        || (category.isSystemManaged && wallets.some((w) => w.id === category.linkedWalletId && !w.archived));
                      return (
                        <div key={category.id} className="flex items-center gap-2 rounded-md bg-muted/40 px-2 py-1.5">
                          <GripVertical className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                          <Icon size={16} className="shrink-0 text-foreground" strokeWidth={1.75} />
                          <span className="min-w-0 flex-1 truncate text-sm">{category.label ?? category.name}</span>
                          <Switch
                            checked={category.rollover}
                            onCheckedChange={(rollover) => updateCategory(category.id, { rollover })}
                            aria-label={`Rollover ${category.label ?? category.name}`}
                          />
                          <button
                            type="button"
                            aria-label={`Move ${category.label ?? category.name} up`}
                            disabled={i === 0}
                            onClick={() => reorderCategory(category.id, rows[i - 1].id)}
                            className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <ChevronUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move ${category.label ?? category.name} down`}
                            disabled={i === rows.length - 1}
                            onClick={() => reorderCategory(category.id, rows[i + 1].id)}
                            className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <ChevronDown className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Edit ${category.label ?? category.name}`}
                            onClick={() => startEdit(category.id)}
                            className="cursor-pointer text-muted-foreground"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${category.label ?? category.name}`}
                            title={reserved ? "System category — cannot delete" : "Delete category"}
                            disabled={reserved}
                            onClick={() => deleteCategory(category.id)}
                            className="cursor-pointer text-muted-foreground disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                    <Button variant="outline" size="sm" onClick={() => startAdd(group.id)}>
                      <Plus className="h-3.5 w-3.5" /> Add category
                    </Button>
                  </div>
                )}
              </div>
            );
          })}

          <div className="flex gap-2 border-t border-border pt-3">
            <Input
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="New envelope group"
              aria-label="New envelope group name"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!newGroupName.trim()}
              onClick={() => { addCategoryGroup(newGroupName); setNewGroupName(""); }}
            >
              <Plus className="h-3.5 w-3.5" /> Add group
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
