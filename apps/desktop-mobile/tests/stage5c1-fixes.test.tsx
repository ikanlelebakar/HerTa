import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCleanSnapshot } from "@herta/core-engine";
import { createInMemoryDatabase } from "@herta/database-sync";
import { hydrateHerTaStore, useHerTa } from "@/lib/store";
import { groupMobileWallets } from "@/components/mobile/mobile-accounts";
import { downloadTextFile } from "@/lib/file-download";
import { useActivityStatus } from "@/lib/activity-status";
import {
  buildQuickEntryDraft,
  computeSplitRemaining,
  validateQuickEntry,
  type BuildQuickEntryInput,
} from "@/components/mobile/quick-entry";

describe("Stage 5C-1 regression tests", () => {
  const origWindow = globalThis.window;

  beforeEach(async () => {
    vi.useFakeTimers();
    useActivityStatus.getState().dismiss();
    await hydrateHerTaStore(createInMemoryDatabase({ seed: buildCleanSnapshot() }));
  });

  afterEach(() => {
    vi.useRealTimers();
    useActivityStatus.getState().dismiss();
    Object.defineProperty(globalThis, "window", {
      value: origWindow,
      configurable: true,
      writable: true,
    });
  });

  it("Bug 1: addAccount persists exact group/typeId and MobileAccounts groups Cash & Bank under Cash (not Investments)", async () => {
    const store = useHerTa.getState();
    await store.addAccount({
      name: "BCA Everyday",
      group: "Cash & Bank",
      currency: "IDR",
      openingBalance: 1_500_000,
      includeInZbb: true,
    });
    await store.addAccount({
      name: "Bibit RDN",
      group: "Investment Cash",
      currency: "IDR",
      openingBalance: 2_500_000,
      includeInZbb: false,
    });
    await store.addAccount({
      name: "Dana Darurat",
      group: "Emergency Fund",
      currency: "IDR",
      openingBalance: 5_000_000,
      includeInZbb: true,
    });
    await store.addAccount({
      name: "Visa Platinum",
      group: "Credit Cards",
      currency: "IDR",
      openingBalance: 0,
      creditLimit: 10_000_000,
      statementDueDay: 25,
      includeInZbb: true,
    });

    const wallets = useHerTa.getState().wallets;
    const bca = wallets.find((w) => w.name === "BCA Everyday");
    const bibit = wallets.find((w) => w.name === "Bibit RDN");
    const ef = wallets.find((w) => w.name === "Dana Darurat");
    const cc = wallets.find((w) => w.name === "Visa Platinum");

    expect(bca?.group).toBe("Cash & Bank");
    expect(bca?.typeId).toBe("wt-bank");
    expect(bca?.isEmergencyFund).toBe(false);

    expect(bibit?.group).toBe("Investment Cash");
    expect(bibit?.typeId).toBe("wt-broker");

    expect(ef?.group).toBe("Emergency Fund");
    expect(ef?.isEmergencyFund).toBe(true);

    expect(cc?.group).toBe("Credit Cards");
    expect(cc?.typeId).toBe("wt-credit-card");

    const grouped = groupMobileWallets(wallets);
    expect(grouped.cash.map((w) => w.name)).toContain("BCA Everyday");
    expect(grouped.investmentCash.map((w) => w.name)).not.toContain("BCA Everyday");
    expect(grouped.investmentCash.map((w) => w.name)).toContain("Bibit RDN");
    expect(grouped.emergency.map((w) => w.name)).toContain("Dana Darurat");
    expect(grouped.credit.map((w) => w.name)).toContain("Visa Platinum");
  });

  it("Bug 3 & UX 2: downloadTextFile uses Android native bridge and drives ActivityStatusBar lifecycle", () => {
    const saveTextFile = vi.fn(() => JSON.stringify({ ok: true, location: "Downloads/herta-key.txt" }));
    Object.defineProperty(globalThis, "window", {
      value: {
        __HERTA_ANDROID__: {
          hasAllFilesAccess: () => true,
          requestAllFilesAccess: () => undefined,
          minimizeApp: () => undefined,
          saveTextFile,
        },
      },
      configurable: true,
      writable: true,
    });

    const okResult = downloadTextFile({
      fileName: "herta-key.txt",
      content: "HTRK-TEST-KEY",
      mimeType: "text/plain;charset=utf-8",
      successLabel: "Saved recovery key",
    });

    expect(saveTextFile).toHaveBeenCalledWith("herta-key.txt", "HTRK-TEST-KEY", "text/plain");
    expect(okResult).toEqual({ ok: true, location: "Downloads/herta-key.txt" });
    expect(useActivityStatus.getState().status).toBe("success");
    expect(useActivityStatus.getState().detail).toBe("Downloads/herta-key.txt");

    // Auto-dismisses after 4s
    vi.advanceTimersByTime(4100);
    expect(useActivityStatus.getState().status).toBe("idle");

    // Error state stays visible until dismissed
    saveTextFile.mockReturnValueOnce(JSON.stringify({ ok: false, error: "Disk full" }));
    const errResult = downloadTextFile({
      fileName: "herta-key.txt",
      content: "HTRK-TEST-KEY",
      errorLabel: "Could not save file",
    });
    expect(errResult).toEqual({ ok: false, error: "Disk full" });
    expect(useActivityStatus.getState().status).toBe("error");
    expect(useActivityStatus.getState().detail).toBe("Disk full");

    vi.advanceTimersByTime(10_000);
    expect(useActivityStatus.getState().status).toBe("error");
    useActivityStatus.getState().dismiss();
    expect(useActivityStatus.getState().status).toBe("idle");
  });

  it("Bugs 4, 5, 6: QuickEntry validates custom dates/months and balanced split transactions", () => {
    const base: BuildQuickEntryInput = {
      type: "EXPENSE",
      date: "2025-11-15",
      amount: 150_000,
      walletId: "wal-bca",
      toWalletId: "",
      categoryId: "cat-groceries",
      note: "Supermarket run",
      crossPoolTransfer: false,
      splitMode: false,
      splits: [],
    };

    // Single transaction with custom historical month/year
    expect(validateQuickEntry(base)).toBe(true);
    const singleDraft = buildQuickEntryDraft(base);
    expect(singleDraft.date).toBe("2025-11-15");
    expect(singleDraft.walletId).toBe("wal-bca");
    expect(singleDraft.categoryId).toBe("cat-groceries");
    expect(singleDraft.splits).toBeUndefined();

    // Unbalanced split is rejected
    const unbalanced: BuildQuickEntryInput = {
      ...base,
      splitMode: true,
      splits: [
        { id: "s1", categoryId: "cat-groceries", amount: "100000", memo: "Food" },
        { id: "s2", categoryId: "cat-household", amount: "20000", memo: "Soap" },
      ],
    };
    expect(computeSplitRemaining(unbalanced.amount, unbalanced.splits)).toBe(30_000);
    expect(validateQuickEntry(unbalanced)).toBe(false);

    // Balanced split is accepted and builds clean split payload
    const balanced: BuildQuickEntryInput = {
      ...base,
      splitMode: true,
      splits: [
        { id: "s1", categoryId: "cat-groceries", amount: "100000", memo: "Food" },
        { id: "s2", categoryId: "cat-household", amount: "50000", memo: "Soap" },
      ],
    };
    expect(computeSplitRemaining(balanced.amount, balanced.splits)).toBe(0);
    expect(validateQuickEntry(balanced)).toBe(true);
    const splitDraft = buildQuickEntryDraft(balanced);
    expect(splitDraft.date).toBe("2025-11-15");
    expect(splitDraft.categoryId).toBeUndefined();
    expect(splitDraft.splits).toEqual([
      { id: "s1", categoryId: "cat-groceries", amount: 100_000, note: "Food" },
      { id: "s2", categoryId: "cat-household", amount: 50_000, note: "Soap" },
    ]);
  });
});
