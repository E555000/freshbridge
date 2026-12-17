import type { MatchCandidate, QuantityUnit } from '@freshbridge/contracts';

export interface SplitPlanItem {
  listingId: string;
  recipientOrgId: string;
  unit: QuantityUnit;
  proposedQuantity: number;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Splits one requested quantity across ranked candidates. The total never exceeds the request, no item exceeds
 * the availability or the recipient capacity, and units or categories are never mixed in one plan.
 */
export function buildSplitPlan(
  matches: MatchCandidate[],
  options: { requestedQuantity: number; maxItems: number; preferredListingId?: string },
): { plan: SplitPlanItem[]; unallocatedQuantity: number } {
  const first = options.preferredListingId
    ? matches.find((match) => match.listingId === options.preferredListingId)
    : matches[0];
  let remaining = options.requestedQuantity;
  if (!first) {
    return { plan: [], unallocatedQuantity: remaining };
  }

  const ranked = [
    first,
    ...matches.filter(
      (match) => match !== first && match.unit === first.unit && match.categoryId === first.categoryId,
    ),
  ];
  const listingStock = new Map<string, number>();
  const recipientCapacity = new Map<string, number>();
  const plan: SplitPlanItem[] = [];

  for (const match of ranked) {
    if (plan.length >= options.maxItems || remaining <= 0) break;
    const stock = listingStock.get(match.listingId) ?? match.availableQuantity;
    const capacity = recipientCapacity.get(match.recipientOrgId) ?? match.recipientMaxCapacity ?? Infinity;
    const proposedQuantity = round3(Math.min(remaining, stock, capacity));
    if (proposedQuantity <= 0) continue;
    plan.push({
      listingId: match.listingId,
      recipientOrgId: match.recipientOrgId,
      unit: match.unit,
      proposedQuantity,
    });
    listingStock.set(match.listingId, round3(stock - proposedQuantity));
    recipientCapacity.set(match.recipientOrgId, round3(capacity - proposedQuantity));
    remaining = round3(remaining - proposedQuantity);
  }
  return { plan, unallocatedQuantity: remaining };
}
