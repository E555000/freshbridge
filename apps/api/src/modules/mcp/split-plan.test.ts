import { describe, expect, it } from 'vitest';
import type { MatchCandidate } from '@freshbridge/contracts';
import { buildSplitPlan } from './split-plan.js';

const match = (listingId: string, overrides: Partial<MatchCandidate> = {}): MatchCandidate =>
  ({
    listingId,
    recipientOrgId: 'ngo',
    categoryId: 'produce',
    unit: 'KG',
    availableQuantity: 20,
    recipientMaxCapacity: 100,
    isEligible: true,
    ...overrides,
  }) as MatchCandidate;

describe('advisory split plan', () => {
  it('splits one request across listings without exceeding the requested total', () => {
    const { plan, unallocatedQuantity } = buildSplitPlan([match('a', { availableQuantity: 8 }), match('b')], {
      requestedQuantity: 20,
      maxItems: 3,
    });
    expect(plan.map((item) => [item.listingId, item.proposedQuantity])).toEqual([['a', 8], ['b', 12]]);
    expect(unallocatedQuantity).toBe(0);
  });

  it('starts from the preferred listing and never mixes units or categories', () => {
    const { plan, unallocatedQuantity } = buildSplitPlan(
      [match('produce'), match('bread', { categoryId: 'bakery', unit: 'UNIT', availableQuantity: 60 })],
      { requestedQuantity: 80, maxItems: 3, preferredListingId: 'bread' },
    );
    expect(plan).toEqual([{ listingId: 'bread', recipientOrgId: 'ngo', unit: 'UNIT', proposedQuantity: 60 }]);
    expect(unallocatedQuantity).toBe(20);
  });

  it('keeps the plan within recipient capacity and the shared stock of one listing', () => {
    const { plan } = buildSplitPlan(
      [
        match('same', { recipientOrgId: 'ngo-1', recipientMaxCapacity: 5 }),
        match('same', { recipientOrgId: 'ngo-2', recipientMaxCapacity: 50 }),
      ],
      { requestedQuantity: 40, maxItems: 3 },
    );
    expect(plan.map((item) => item.proposedQuantity)).toEqual([5, 15]);
  });
});
