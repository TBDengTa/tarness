import type { ModelProviderBalanceItem } from "@tarness/client-contract";

export interface BalanceGroup {
  readonly currency: string;
  readonly total?: ModelProviderBalanceItem;
  readonly breakdown: ReadonlyArray<ModelProviderBalanceItem>;
}

/** Preserve provider order, one group per currency; totals stay first within a group. */
export function groupBalanceItems(items: ReadonlyArray<ModelProviderBalanceItem>): BalanceGroup[] {
  const byCurrency = new Map<string, { currency: string; total?: ModelProviderBalanceItem; breakdown: ModelProviderBalanceItem[] }>();
  for (const item of items) {
    const currency = item.currency?.trim() ?? "";
    let group = byCurrency.get(currency);
    if (!group) {
      group = { currency, breakdown: [] };
      byCurrency.set(currency, group);
    }
    if (item.kind === "total" && !group.total) group.total = item;
    else group.breakdown.push(item);
  }
  return [...byCurrency.values()].map((group) => ({
    currency: group.currency,
    ...(group.total ? { total: group.total } : {}),
    breakdown: group.breakdown,
  }));
}

/** Format an exact decimal amount with a common currency symbol; unknown currencies stay as codes. */
export function formatBalanceAmount(amount: string, currency?: string): string {
  const code = currency?.trim().toUpperCase() ?? "";
  if (code === "CNY" || code === "RMB") return `¥${amount}`;
  if (code === "USD") return `$${amount}`;
  return code ? `${amount} ${code}` : amount;
}