// Finale fix 4: raw provider errors are never shown or spoken; the console keeps them.
import type { VoiceResponse } from '@shared/contracts/voice.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { friendlyMessage, isRawError, voiceCallErrorText } from '@/lib/errorText.ts';
import { setUiLanguage, t } from '@/lib/i18n.ts';

const invokeVoice = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const setPrice = vi.hoisted(() => vi.fn());
const getCatalogue = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ markOrderReady: vi.fn(), markBillPaid: vi.fn(), getBriefing: vi.fn(), getCatalogue, createProduct: vi.fn(), setPrice, getExpiring: vi.fn() }));
vi.mock('@/lib/voice.ts', () => ({ invokeVoice, invokeVoiceAudio: vi.fn(), ttsLanguage: () => 'en' }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => ({ shop: { id: 'shop', name: 'S', upi_vpa: null } }) } }));
vi.mock('@/ui/Toast', () => ({ showToast: vi.fn(), hideToast: vi.fn() }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel: vi.fn() }) }));

const { useOwnerVoice } = await import('../ownerVoice.ts');
const { useOwnerCatalogue } = await import('../catalogueStore.ts');
const { SLOW_NETWORK_MESSAGE } = await import('../rpcTimeout.ts');

const callError = (code: string, message: string) => Object.assign(new Error(message), { name: 'VoiceCallError', code });
const ALL_FAILED = 'All models failed: google/x: HTTP 429: {"message":"Rate limit exceeded"} | openai/y: The operation was aborted due to timeout';
const RAW: [string, string][] = [
  ['llm_failed', ALL_FAILED],
  ['llm_failed', 'All models failed: anthropic/z: HTTP 402: {"message":"Insufficient credits"}'],
  ['stt_failed', 'Sarvam STT HTTP 503: upstream connect error'],
  ['internal', 'Catalogue load failed: TypeError: fetch failed'],
  ['unauthorized', 'Invalid JWT'],
  ['bad_request', '[{"code":"invalid_type"}]'],
  ['timeout', "Didn't get that, say it again"],
];
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  for (const m of [invokeVoice, speak, setPrice, getCatalogue]) m.mockReset();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const surf = { shop_product_id: 'surf', product_id: 'p', name: 'Surf', brand: null, category: 'x', pack_size: null, unit: 'pcs', is_loose: false, price_paise: 5800, mrp_paise: 6000, stock: 5, reorder_level: 1 };
  const index = new Map([['surf', surf]]);
  useOwnerCatalogue.setState({ shopId: 'shop', items: [surf], index, ready: Promise.resolve(index) } as never);
  useOwnerVoice.getState().clear();
  useOwnerVoice.setState({ busy: false });
  return () => {
    warn.mockRestore();
    setUiLanguage('en');
  };
});

describe('a failed voice call', () => {
  for (const lang of ['en', 'ta', 'hi'] as const) {
    it(`${lang}: every provider error is shown and spoken as the "say it again" line`, async () => {
      setUiLanguage(lang);
      for (const [code, message] of RAW) {
        speak.mockReset();
        invokeVoice.mockRejectedValue(callError(code, message));
        await useOwnerVoice.getState().sendText('bill 1 rendu surf');
        expect(useOwnerVoice.getState().feedback, message).toMatchObject({ kind: 'error', text: t('voice.timeout') });
        expect(speak.mock.calls, message).toEqual([[t('voice.timeout'), lang]]);
      }
      expect(warn.mock.calls.flat().join('\n')).toContain('HTTP 429');
    });
  }

  it('no connection keeps its own line; a crash in the app is not read out either', async () => {
    expect(voiceCallErrorText(callError('network', 'Failed to send a request to the Edge Function'))).toBe(t('voice.failed'));
    expect(voiceCallErrorText(new TypeError("Cannot read properties of undefined (reading 'intents')"))).toBe(t('voice.timeout'));
  });
});

describe('a step that fails after the reply', () => {
  const reply = { transcript: 'surf rate 62', language: 'en-IN', intents: [{ type: 'set_price', shop_product_id: 'surf', price_paise: 6200 }], echo_text: 'x', model: null, fast_path: true, timings: {} } as unknown as VoiceResponse;
  it('a gateway error or a stalled network is translated, the database\'s own sentence is kept', async () => {
    setUiLanguage('ta');
    invokeVoice.mockResolvedValue(reply);
    for (const [raw, shown] of [
      ['502 Bad Gateway', t('voice.timeout')],
      ['TypeError: Failed to fetch', t('voice.timeout')],
      [SLOW_NETWORK_MESSAGE, t('net.slow')],
      ['price must be between ₹1 and ₹1,00,000', 'price must be between ₹1 and ₹1,00,000'],
    ] as const) {
      setPrice.mockRejectedValueOnce(new Error(raw));
      await useOwnerVoice.getState().sendText('surf rate 62');
      expect(useOwnerVoice.getState().feedback?.text).toBe(`Surf: ${shown}`);
    }
  });
});

describe('what counts as raw', () => {
  it('the sentences our database functions write are not raw', () => {
    for (const m of ['only 7 in stock', 'only 500 in stock', 'this barcode already belongs to Surf Excel 500 g', 'Not enough stock for Maggi', 'mode must be upi, cash or credit', 'price is above the MRP of ₹450', 'order not found for this shop', 'item not found in this shop', 'All 5 bills are in use. Close or cancel Bill 2 first, then pick up this order.']) {
      expect(isRawError(m), m).toBe(false);
      expect(friendlyMessage(m)).toBe(m);
    }
  });
  it('provider, gateway, network and parser texts are', () => {
    for (const m of [ALL_FAILED, 'HTTP 500', 'status: 503', '429 Too Many Requests', 'out of credits', 'The operation timed out', '<html><body>502</body></html>', '{"error":"x"}', 'Unexpected token < in JSON', 'JWT expired', 'canceling statement due to statement timeout', 'Edge Function returned a non-2xx status code']) {
      expect(isRawError(m), m).toBe(true);
    }
  });
});
