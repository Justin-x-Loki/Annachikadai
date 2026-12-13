// Round 4 stage 3: camera + voice. Vision responses are mocked; no network.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import { base64ByteLength, MAX_IMAGE_BYTES, VoiceRequestSchema, VoiceResponseSchema, type VoiceRequest } from '../../contracts/voice.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { runPipeline, VoiceHttpError } from '../pipeline.ts';
import { DEFAULT_VISION_MODEL, parseVisionModels, VISION_TOOL, type VisionRead } from '../vision.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID, type FetchMock } from './fake-backend.ts';

const TODAY = '2026-12-10';
const JPEG = '/9j/' + 'A'.repeat(400);
const UTTERANCE = 'idha add panniko, pathu vandhu iruku load la';

const read = (over: Partial<VisionRead> = {}): VisionRead => ({
  name: 'Surf Excel', brand: 'Surf Excel', pack_size: 500, unit: 'g', is_loose: false, mrp_paise: 12000, expiry: null, confidence: 0.92, ...over,
});

const isVision = (body: FetchMock['llmBodies'][number]): boolean =>
  (body.tools as { function: { name: string } }[]).some((t) => t.function.name === 'report_product');

async function run(text: string, opts: { vision?: VisionRead | Response | ((n: number) => VisionRead | Response); image?: string | null; extra?: Partial<VoiceRequest> } = {}) {
  const fb = fakeClient();
  let n = 0;
  const fm = fetchMock({
    llm: (body) => {
      if (!isVision(body)) return [];
      n++;
      const v = typeof opts.vision === 'function' ? opts.vision(n) : (opts.vision ?? read());
      return v instanceof Response ? v : [{ name: 'report_product', args: v }];
    },
  });
  const request = VoiceRequestSchema.parse({
    text, mode: 'owner', shop_id: SHOP_ID, today: TODAY, language_hint: 'en',
    ...(opts.image === null ? {} : { image_base64: opts.image ?? JPEG, image_mime: 'image/jpeg' }),
    ...opts.extra,
  });
  const res = await runPipeline({
    client: fb.client, userId: USER_ID, request,
    env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model'], visionModels: ['vision-a', 'vision-b'], fetchImpl: fm.fetchImpl },
  });
  expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
  return { res: res.response, debug: res.debug, fm, visionCalls: () => fm.llmBodies.filter(isVision) };
}

beforeEach(() => clearCatalogueCache());

describe('vision request contract', () => {
  it('image_base64 is optional, JPEG only, and capped at 1.5 MB decoded', () => {
    const base = { text: 'idha add panniko', mode: 'owner', shop_id: SHOP_ID };
    expect(VoiceRequestSchema.safeParse(base).success).toBe(true);
    expect(VoiceRequestSchema.safeParse({ ...base, image_base64: JPEG }).success).toBe(true);
    expect(VoiceRequestSchema.safeParse({ ...base, image_base64: `data:image/jpeg;base64,${JPEG}` }).success).toBe(true);
    expect(VoiceRequestSchema.safeParse({ ...base, image_base64: 'iVBORw0KGgo' + 'A'.repeat(40) }).success).toBe(false); // PNG
    const big = '/9j/' + 'A'.repeat(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8);
    expect(base64ByteLength(big)).toBeGreaterThan(MAX_IMAGE_BYTES);
    const r = VoiceRequestSchema.safeParse({ ...base, image_base64: big });
    expect(r.success).toBe(false);
    expect(r.error?.message).toContain('image_too_large');
  });

  it('oversize image: the pipeline refuses it too (400), before any model call', async () => {
    const fb = fakeClient();
    const fm = fetchMock();
    const big = '/9j/' + 'A'.repeat(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8);
    const request = { ...VoiceRequestSchema.parse({ text: UTTERANCE, mode: 'owner', shop_id: SHOP_ID }), image_base64: big };
    await expect(runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } })).rejects.toMatchObject({
      code: 'bad_request',
      status: 400,
    } satisfies Partial<VoiceHttpError>);
    expect(fm.llmCalls()).toBe(0);
  });

  it('vision models: LLM_VISION_MODEL first, the shared fallback list after; default from the same family', () => {
    expect(parseVisionModels('', '')).toEqual([DEFAULT_VISION_MODEL]);
    expect(DEFAULT_VISION_MODEL.startsWith('anthropic/claude-haiku')).toBe(true);
    expect(parseVisionModels('google/gemini-3-flash', 'a/b, google/gemini-3-flash')).toEqual(['google/gemini-3-flash', 'a/b']);
  });
});

describe('camera + voice', () => {
  it('exact match: a locked catalogue item -> receive_stock with the spoken quantity and the printed expiry', async () => {
    const { res, visionCalls } = await run(UTTERANCE, { vision: read({ expiry: '2027-06-30' }) });
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 10, expiry: '2027-06-30' }] }]);
    expect(res.echo_text).toBe('Stock in: 10 × Surf Excel 500 g, expiry 30 Jun 2027');
    expect(res.timings.vision_ms).toEqual(expect.any(Number));
    // One forced tool call with the image attached as a data URL.
    const body = visionCalls()[0] as FetchMock['llmBodies'][number] & { tool_choice: unknown };
    expect(body.model).toBe('vision-a');
    expect(body.tool_choice).toEqual({ type: 'function', function: { name: 'report_product' } });
    expect(body.tools).toEqual([VISION_TOOL]);
    const content = body.messages.find((m) => m.role === 'user')?.content as { type: string; image_url?: { url: string } }[];
    expect(content[1]?.image_url?.url).toBe(`data:image/jpeg;base64,${JPEG}`);
  });

  it('review r4: a printed date that is not real, already past or absurdly far is not written with the receipt', async () => {
    for (const expiry of ['2027-02-30', '2026-11-01', '2099-01-01']) {
      clearCatalogueCache();
      const { res } = await run(UTTERANCE, { vision: read({ expiry }) });
      expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 10 }] }]);
    }
  });

  it('no quantity spoken means 1; a spoken expiry wins over the printed one', async () => {
    const { res } = await run('idha add panniko, expiry naalaikku', { vision: read({ expiry: '2027-06-30' }) });
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 1, expiry: '2026-12-11' }] }]);
  });

  it('near match: no locked item -> add_product prefilled from the photo, with up to 3 near matches', async () => {
    const { res } = await run(UTTERANCE, { vision: read({ name: 'Surf Excel Matic', pack_size: 2, unit: 'kg', mrp_paise: 49000 }) });
    expect(res.intents).toHaveLength(1);
    const ap = res.intents[0] as Extract<Intent, { type: 'add_product' }>;
    expect(ap).toMatchObject({ type: 'add_product', name: 'Surf Excel Matic', brand: 'Surf Excel', pack_size: 2, unit: 'kg', mrp_paise: 49000, qty: 10, needs_confirm: true, source: 'image' });
    expect(ap.alternatives?.length).toBeGreaterThan(0);
    expect(ap.alternatives?.length).toBeLessThanOrEqual(3);
    for (const a of ap.alternatives ?? []) expect(a.shop_product_id).toMatch(/^sp-surf/);
    expect(res.echo_text).toMatch(/^Is this Surf Excel .+\?$/);
  });

  it('new product: nothing like it in the shop -> add_product with no alternatives, never an invented id', async () => {
    const { res } = await run('pudhu item idha, anju rubai, irupadhu packet', {
      vision: read({ name: 'Tiger Krunch Biscuit', brand: 'Tiger', pack_size: 60, unit: 'g', mrp_paise: 1000, expiry: '2027-04-30' }),
    });
    expect(res.intents).toEqual([
      {
        type: 'add_product', name: 'Tiger Krunch Biscuit', brand: 'Tiger', pack_size: 60, unit: 'g', is_loose: false, price_paise: 500, mrp_paise: 1000,
        qty: 20, expiry: '2027-04-30', needs_confirm: true, source: 'image',
      },
    ]);
    expect(res.echo_text).toBe('New item: Tiger Krunch Biscuit 60 g, ₹5, 20 packets, expiry 30 Apr 2027. Please confirm');
  });

  it('unreadable image: asks the owner to say the item name, keeping the quantity for the chip', async () => {
    const { res } = await run(UTTERANCE, { vision: read({ name: '', brand: null, pack_size: null, unit: null, mrp_paise: null, confidence: 0 }) });
    expect(res.intents).toHaveLength(1);
    expect(res.intents[0]).toMatchObject({ type: 'ask_clarification', then: 'receive_stock', qty: 10, question: 'Which item is it? Please say the item name.' });
  });

  it('a malformed vision answer counts as unreadable', async () => {
    const { res } = await run(UTTERANCE, { vision: { ...read(), pack_size: -3 } as VisionRead });
    expect(res.intents[0]).toMatchObject({ type: 'ask_clarification', then: 'receive_stock' });
  });

  it('vision failure: one attempt + one fallback, then the name question (no 5xx for the owner)', async () => {
    const { res, visionCalls, debug } = await run(UTTERANCE, { vision: () => new Response('{"error":{"message":"overloaded"}}', { status: 503 }) });
    expect(visionCalls().map((b) => b.model)).toEqual(['vision-a', 'vision-b']);
    expect(res.intents[0]).toMatchObject({ type: 'ask_clarification', then: 'receive_stock', qty: 10 });
    expect(debug.vision?.status).toBe('failed');
  });

  it('the fallback model answers when the first fails', async () => {
    const { res } = await run(UTTERANCE, { vision: (n) => (n === 1 ? new Response('{}', { status: 500 }) : read()) });
    expect(res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 10 }] }]);
  });

  it('price follow-up "onnu 50 rs" after the photo add -> set_price for the last item', async () => {
    const first = await run(UTTERANCE, { vision: read({ name: 'Tiger Krunch Biscuit', brand: 'Tiger', pack_size: 60, unit: 'g' }) });
    const ap = first.res.intents[0] as Extract<Intent, { type: 'add_product' }>;
    expect(ap.type).toBe('add_product');
    // The client remembers what it just did and sends it as context.last_action.
    const pending = { type: 'add_product' as const, items: [{ name: ap.name }] };
    const follow = await run('onnu 50 rs', { image: null, extra: { context: { open_bills: [], last_action: pending } } });
    expect(follow.res.intents).toEqual([{ type: 'set_price', price_paise: 5000, applies_to: 'last_item' }]);
    expect(follow.res.echo_text).toBe('Rate ₹50');
    expect(follow.visionCalls()).toHaveLength(0);
    // After a matched receipt the follow-up carries the id.
    const matched = { type: 'receive_stock' as const, items: [{ shop_product_id: 'sp-surf500', name: 'Surf Excel 500 g' }] };
    const f2 = await run('onnu 50 rs', { image: null, extra: { context: { open_bills: [], last_action: matched } } });
    expect(f2.res.intents).toEqual([{ type: 'set_price', shop_product_id: 'sp-surf500', price_paise: 5000, applies_to: 'last_item' }]);
    expect(f2.res.echo_text).toBe('Surf Excel 500 g: rate ₹50');
  });

  it('price in the same breath: "idha add panniko, pathu vandhu iruku, onnu 115 rs"', async () => {
    const { res } = await run('idha add panniko, pathu vandhu iruku, onnu 115 rs', { vision: read() });
    expect(res.intents).toEqual([
      { type: 'receive_stock', items: [{ shop_product_id: 'sp-surf500', qty: 10 }] },
      { type: 'set_price', shop_product_id: 'sp-surf500', price_paise: 11500, applies_to: 'last_item' },
    ]);
  });

  it('no photo is read when the item is named, or for customers', async () => {
    const named = await run('10 Maggi aaya', { vision: read() });
    expect(named.visionCalls()).toHaveLength(0);
    expect(named.res.timings.vision_ms).toBe(0);
    expect(named.res.intents).toEqual([{ type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 10 }] }]);
  });

  it('without a photo "idha add panniko" asks for the name (unchanged safety)', async () => {
    const { res, visionCalls } = await run(UTTERANCE, { image: null });
    expect(visionCalls()).toHaveLength(0);
    expect(res.intents[0]).toMatchObject({ type: 'ask_clarification', then: 'receive_stock', qty: 10 });
  });
});
