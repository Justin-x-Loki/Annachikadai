// Distributor mode (0023): speech from the owner's Supply screen (context.mode 'supply'). Every item
// is a quantity line for the order, "send" ends it, nothing touches a bill, no model is asked, and a
// photo or barcode is never read.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Intent } from '../../contracts/intents.ts';
import { VoiceRequestSchema, VoiceResponseSchema, type VoiceRequest } from '../../contracts/voice.ts';
import { makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { clarifyText } from '../echo-text.ts';
import { runPipeline } from '../pipeline.ts';
import { stripSendWords, SUPPLY_ALLOWED, supplyIntents } from '../supply.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';

const TODAY = '2026-12-10';
const JPEG = '/9j/' + 'A'.repeat(400);
const BILL_TYPES = ['add_items', 'switch_bill', 'cancel_bill', 'mark_paid', 'remove_item', 'set_qty', 'pickup_order', 'set_price', 'add_product'];

async function run(text: string, extra: Partial<VoiceRequest> = {}, language: 'en' | 'ta' | 'hi' = 'en') {
  clearCatalogueCache();
  const fb = fakeClient({ catalogue: makeCatalogue() });
  const fm = fetchMock({ llm: () => [] });
  const request = VoiceRequestSchema.parse({
    text,
    mode: 'owner',
    shop_id: SHOP_ID,
    today: TODAY,
    language_hint: 'en',
    ui_language: language,
    context: { open_bills: [1], active_bill: 1, mode: 'supply' },
    ...extra,
  });
  const res = await runPipeline({
    client: fb.client,
    userId: USER_ID,
    request,
    env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['text-model'], visionModels: ['vision-a'], fetchImpl: fm.fetchImpl },
  });
  expect(VoiceResponseSchema.safeParse(res.response).success).toBe(true);
  return { res: res.response, debug: res.debug, llmCalls: fm.llmCalls() };
}

const types = (intents: readonly Intent[]) => intents.map((i) => i.type);
const noBill = (intents: readonly Intent[]) => expect(types(intents).filter((t) => BILL_TYPES.includes(t))).toEqual([]);
const asks = (intents: readonly Intent[]) => intents.filter((i): i is Extract<Intent, { type: 'ask_clarification' }> => i.type === 'ask_clarification');

beforeEach(() => clearCatalogueCache());

describe('stripSendWords', () => {
  it.each([
    ['10 Surf send', '10 Surf', true],
    ['pathu Surf anuppu', 'pathu Surf', true],
    ['das Surf bhej do', 'das Surf', true],
    ['place order', '', true],
    ['order podu', '', true],
    ['அனுப்புங்க', '', true],
    ['भेजो', '', true],
    ['10 Surf, 5 Maggi', '10 Surf, 5 Maggi', false],
  ])('%s', (text, rest, send) => {
    expect(stripSendWords(text)).toEqual({ text: rest, send });
  });
});

describe('supplyIntents', () => {
  it('drops bill and rate intents, words the question for ordering, and puts close_bill last on send', () => {
    const notes: string[] = [];
    const out = supplyIntents(
      [
        { type: 'set_price', shop_product_id: 'sp-surf500', price_paise: 9000 },
        { type: 'ask_clarification', question: clarifyText('en', 'scan_qty'), options: [{ shop_product_id: 'sp-surf500', label: 'Surf' }], spoken_phrase: 'surf', then: 'receive_stock' },
        { type: 'receive_stock', items: [{ shop_product_id: 'sp-maggi', qty: 5 }] },
      ],
      'en',
      { send: true, transcript: 'surf 5 maggi send' },
      notes,
    );
    expect(types(out)).toEqual(['ask_clarification', 'receive_stock', 'close_bill']);
    expect(asks(out)[0]!.question).toBe(clarifyText('en', 'supply_qty'));
    expect(notes).toContain('supply: dropped set_price');
    expect(out.every((i) => SUPPLY_ALLOWED.has(i.type))).toBe(true);
  });

  it('nothing usable and no send: one ordering hint', () => {
    const out = supplyIntents([], 'ta', { send: false, transcript: 'hmm' }, []);
    expect(out).toEqual([{ type: 'ask_clarification', question: clarifyText('ta', 'supply_only'), options: [], spoken_phrase: 'hmm', then: 'receive_stock' }]);
  });
});

describe('supply mode through the pipeline', () => {
  it('"10 Surf Excel 500 g, 5 Maggi" is two order lines, no model, no bill', async () => {
    const { res, llmCalls } = await run('10 Surf Excel 500 g, 5 Maggi');
    expect(llmCalls).toBe(0);
    noBill(res.intents);
    const lines = res.intents.flatMap((i) => (i.type === 'receive_stock' ? i.items : []));
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ shop_product_id: 'sp-surf500', qty: 10 }),
        expect.objectContaining({ shop_product_id: 'sp-maggi', qty: 5 }),
      ]),
    );
  });

  it('an item without a number asks "How many to order?" in the owner\'s language', async () => {
    for (const lang of ['en', 'ta', 'hi'] as const) {
      const { res } = await run('Maggi', {}, lang);
      const q = asks(res.intents);
      expect(q).toHaveLength(1);
      expect(q[0]!.question).toBe(clarifyText(lang, 'supply_qty'));
      expect(q[0]!.options.map((o) => o.shop_product_id)).toEqual(['sp-maggi']);
    }
  });

  it('"5 Maggi send" adds the line and asks to send (close_bill last)', async () => {
    const { res } = await run('5 Maggi send');
    expect(types(res.intents)).toEqual(['receive_stock', 'close_bill']);
  });

  it('"send" alone is only the send', async () => {
    const { res } = await run('send');
    expect(res.intents).toEqual([{ type: 'close_bill' }]);
  });

  it('a bill command on the Supply screen writes nothing to a bill', async () => {
    const { res } = await run('Bill 1 close');
    noBill(res.intents);
    expect(types(res.intents)).not.toContain('close_bill');
  });

  it('never reads a photo or a barcode', async () => {
    const { res, llmCalls, debug } = await run('idha 10', { image_base64: JPEG, image_mime: 'image/jpeg', barcode: '8900000000012' });
    expect(llmCalls).toBe(0);
    expect(debug.vision).toBeUndefined();
    noBill(res.intents);
    expect(types(res.intents)).not.toContain('receive_stock');
  });

  it('a "new item" sentence never opens a new-item card', async () => {
    const { res } = await run('new item Tiger biscuit 10');
    expect(types(res.intents)).not.toContain('add_product');
  });
});
