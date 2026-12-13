// The owner's catalogue store: the change time the voice server gets, and retries of a load that
// failed or came back empty.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCatalogue = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ getCatalogue }));

const { RETRY_DELAYS_MS, stopCatalogueRetry, useOwnerCatalogue } = await import('../catalogueStore.ts');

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

describe('a load that failed or came back empty is tried again', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => {
      stopCatalogueRetry();
      vi.useRealTimers();
    };
  });
  const st = () => useOwnerCatalogue.getState();

  it('failed: again after 2 s, then 5 s, until it works; then no more', async () => {
    getCatalogue.mockRejectedValueOnce(new Error('Failed to fetch')).mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValue([row('a')]);
    await st().load('shop');
    expect(st().error).toBe('Failed to fetch');
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    expect(getCatalogue).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[1]);
    expect(getCatalogue).toHaveBeenCalledTimes(3);
    expect(st()).toMatchObject({ error: null, items: [row('a')] });
    expect((await st().ready).has('a')).toBe(true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(getCatalogue).toHaveBeenCalledTimes(3);
  });

  it('empty: asked for a few more times, not forever', async () => {
    getCatalogue.mockResolvedValue([]);
    await st().load('shop');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(getCatalogue).toHaveBeenCalledTimes(1 + RETRY_DELAYS_MS.length);
  });

  it('a failed reload keeps the list on screen and starts no retries', async () => {
    getCatalogue.mockResolvedValueOnce([row('a')]).mockRejectedValue(new Error('Failed to fetch'));
    await st().load('shop');
    expect((await st().reload()).has('a')).toBe(true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(getCatalogue).toHaveBeenCalledTimes(2);
  });

  it('leaving the owner screens stops the retries', async () => {
    getCatalogue.mockRejectedValue(new Error('Failed to fetch'));
    await st().load('shop');
    stopCatalogueRetry();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(getCatalogue).toHaveBeenCalledTimes(1);
  });
});
