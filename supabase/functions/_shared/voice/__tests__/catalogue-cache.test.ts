// Finale fix 2: the voice server's catalogue copy follows `catalogue_changed_at` from the app.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { VoiceRequestSchema } from '../../contracts/voice.ts';
import { makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { clearCatalogueCache, CLOCK_SKEW_MS, loadCatalogue } from '../catalogue-cache.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';

const murukku = { ...makeCatalogue()[0]!, shop_product_id: 'sp-murukku', product_id: 'p-murukku', name: 'Kumar Murukku', brand: 'Kumar', pack_size: null, unit: 'pcs' as const, is_loose: false, price_paise: 2000, gtin: null };
const reads = (fb: ReturnType<typeof fakeClient>) => fb.reads.filter((t) => t === 'shop_products').length;

beforeEach(() => {
  clearCatalogueCache();
  vi.useFakeTimers({ now: 10_000_000, toFake: ['Date'] });
  return () => vi.useRealTimers();
});

describe('loadCatalogue and catalogue_changed_at', () => {
  it('no field (older app): the 60 s cache as before', async () => {
    const fb = fakeClient();
    await loadCatalogue(fb.client, SHOP_ID);
    vi.advanceTimersByTime(59_000);
    await loadCatalogue(fb.client, SHOP_ID);
    expect(reads(fb)).toBe(1);
    vi.advanceTimersByTime(2_000);
    await loadCatalogue(fb.client, SHOP_ID);
    expect(reads(fb)).toBe(2);
  });

  it('a change after the copy was read refetches once, not on every request', async () => {
    const fb = fakeClient();
    await loadCatalogue(fb.client, SHOP_ID);
    vi.advanceTimersByTime(5_000);
    const changed = Date.now();
    for (let i = 0; i < 3; i++) await loadCatalogue(fb.client, SHOP_ID, changed);
    expect(reads(fb)).toBe(2);
    await loadCatalogue(fb.client, SHOP_ID); // another device without the field shares the new copy
    expect(reads(fb)).toBe(2);
  });

  it('a change long before the copy was read does not refetch', async () => {
    const fb = fakeClient();
    const changed = Date.now() - CLOCK_SKEW_MS - 1;
    await loadCatalogue(fb.client, SHOP_ID);
    await loadCatalogue(fb.client, SHOP_ID, changed);
    expect(reads(fb)).toBe(1);
  });

  it('device clocks: behind by 30 s still refetches; ahead by a day refetches once and does not hide others', async () => {
    const fb = fakeClient();
    await loadCatalogue(fb.client, SHOP_ID);
    vi.advanceTimersByTime(1_000);
    await loadCatalogue(fb.client, SHOP_ID, Date.now() - 30_000);
    expect(reads(fb)).toBe(2);
    const ahead = Date.now() + 86_400_000;
    await loadCatalogue(fb.client, SHOP_ID, ahead);
    await loadCatalogue(fb.client, SHOP_ID, ahead);
    expect(reads(fb)).toBe(3);
    vi.advanceTimersByTime(1_000);
    await loadCatalogue(fb.client, SHOP_ID, Date.now());
    expect(reads(fb)).toBe(4);
  });

  it('a read already under way when the change was made is not reused', async () => {
    const fb = fakeClient();
    const first = loadCatalogue(fb.client, SHOP_ID);
    const changed = Date.now();
    const second = loadCatalogue(fb.client, SHOP_ID, changed);
    const third = loadCatalogue(fb.client, SHOP_ID, changed);
    expect(await second).toBe(await third);
    expect(await second).not.toBe(await first);
    expect(reads(fb)).toBe(2);
  });
});

describe('the request field', () => {
  const req = (context: object) => VoiceRequestSchema.parse({ text: 'x', mode: 'owner', shop_id: SHOP_ID, context });
  it('is optional and never a 400', () => {
    expect(req({}).context.catalogue_changed_at).toBeUndefined();
    expect(req({ catalogue_changed_at: 1_797_000_000_000 }).context.catalogue_changed_at).toBe(1_797_000_000_000);
    for (const bad of ['now', -5, 1.5, null]) expect(req({ catalogue_changed_at: bad }).context.catalogue_changed_at).toBeUndefined();
  });

  it('an item added a second ago is billed at once', async () => {
    const before = makeCatalogue();
    const say = async (catalogue: typeof before, context: object) => {
      const request = VoiceRequestSchema.parse({ text: 'Bill 1, rendu Kumar Murukku', mode: 'owner', shop_id: SHOP_ID, context });
      const fm = fetchMock({ llm: () => [] });
      const r = await runPipeline({ client: fakeClient({ catalogue }).client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
      return r.response.intents.flatMap((i) => (i.type === 'add_items' ? i.items.map((x) => [x.shop_product_id, x.qty]) : []));
    };
    expect(await say(before, {})).toEqual([]); // warms the copy without the item
    const after = [...before, murukku];
    expect(await say(after, {})).toEqual([]); // an older app: still the old copy
    expect(await say(after, { catalogue_changed_at: Date.now() })).toEqual([['sp-murukku', 2]]);
  });
});
