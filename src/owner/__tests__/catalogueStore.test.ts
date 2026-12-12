// The owner's catalogue store: the change time the voice server gets.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCatalogue = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ getCatalogue }));

const { useOwnerCatalogue } = await import('../catalogueStore.ts');

const row = (id: string) => ({ shop_product_id: id, product_id: `p-${id}`, name: id, price_paise: 1000 });

beforeEach(async () => {
  getCatalogue.mockReset();
  await useOwnerCatalogue.getState().load(null);
  vi.useFakeTimers({ now: 1_000, toFake: ['Date'] });
  return () => vi.useRealTimers();
});

describe('changedAt (sent as catalogue_changed_at)', () => {
  it('is the time of the last load, and moves on every reload (item added, rate changed)', async () => {
    expect(useOwnerCatalogue.getState().changedAt).toBeNull();
    getCatalogue.mockResolvedValue([row('a')]);
    await useOwnerCatalogue.getState().load('shop');
    expect(useOwnerCatalogue.getState().changedAt).toBe(1_000);
    vi.setSystemTime(5_000);
    const p = useOwnerCatalogue.getState().reload();
    // Set before the rows arrive: a command said at once already carries it.
    expect(useOwnerCatalogue.getState().changedAt).toBe(5_000);
    await p;
    expect(useOwnerCatalogue.getState().changedAt).toBe(5_000);
  });
});
