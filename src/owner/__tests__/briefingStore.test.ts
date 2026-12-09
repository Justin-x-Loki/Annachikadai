import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Briefing } from '@/lib/rpcTypes.ts';

import { isBriefingPlaying, loadBriefing, playBriefing, selectBriefingScript, stopBriefing, useBriefingStore } from '../briefingStore.ts';

const getBriefing = vi.hoisted(() => vi.fn());
const speak = vi.hoisted(() => vi.fn());
const cancel = vi.hoisted(() => vi.fn());
const hasVoice = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db.ts', () => ({ getBriefing }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak, cancel, hasVoice }) }));

const briefing: Briefing = {
  shop_id: 'shop',
  generated_at: '2026-12-09T03:00:00Z',
  today: '2026-12-09',
  yesterday: { date: '2026-12-08', total_paise: 100000, bill_count: 3 },
  out_of_stock_count: 0,
  out_of_stock: [],
  low_stock_count: 0,
  low_stock: [],
  pending_orders: 0,
  ready_orders: 0,
  festivals: [
    {
      name: 'Pongal',
      name_ta: 'பொங்கல்',
      name_hi: 'पोंगल',
      date: '2027-01-14',
      days_away: 36,
      last_year_from: '2026-01-10',
      last_year_to: '2026-01-16',
      items: [
        { shop_product_id: 'j', sku: 'jaggery-loose', name: 'Jaggery (loose)', unit: 'kg', is_loose: true, uplift: 3, last_year_qty: 57, normal_fortnight_qty: 38, expected_need: 57, stock: 4 },
      ],
    },
  ],
};

beforeEach(() => {
  getBriefing.mockReset();
  speak.mockReset();
  cancel.mockReset();
  hasVoice.mockReset();
  hasVoice.mockReturnValue(true);
  useBriefingStore.setState({ shopId: null, status: 'idle', briefing: null, error: null, lang: 'en', playing: false, notice: null });
});

describe('briefing store', () => {
  it('gives up on a stalled get_briefing after 15 s and says the network is slow', async () => {
    vi.useFakeTimers();
    try {
      getBriefing.mockImplementation(() => new Promise(() => {}));
      useBriefingStore.setState({ shopId: 'shop' });
      const p = playBriefing();
      await vi.advanceTimersByTimeAsync(15_000);
      await p;
      expect(useBriefingStore.getState()).toMatchObject({ status: 'error', briefing: null, error: 'Network is slow, say it again' });
      expect(speak).toHaveBeenCalledWith('Network is slow, say it again', 'en');
      expect(isBriefingPlaying()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('loads through get_briefing for the given shop', async () => {
    getBriefing.mockResolvedValue(briefing);
    await loadBriefing('shop');
    expect(getBriefing).toHaveBeenCalledWith({ p_shop_id: 'shop' });
    expect(useBriefingStore.getState()).toMatchObject({ status: 'ready', briefing, error: null });
    expect(selectBriefingScript(useBriefingStore.getState())!.text).toMatch(/You have 4 kg\.$/);
  });

  it('reports a failed load and keeps nothing to play', async () => {
    getBriefing.mockRejectedValue(new Error('function get_briefing does not exist'));
    await loadBriefing('shop');
    expect(useBriefingStore.getState()).toMatchObject({ status: 'error', briefing: null });
    await playBriefing();
    expect(speak).not.toHaveBeenCalled();
    expect(isBriefingPlaying()).toBe(false);
  });

  it('play speaks the script in the chosen language and stops when speech ends', async () => {
    getBriefing.mockResolvedValue(briefing);
    await loadBriefing('shop');
    await playBriefing();
    expect(isBriefingPlaying()).toBe(true);
    const [text, lang, opts] = speak.mock.calls[0] as [string, string, { onEnd: () => void }];
    expect(lang).toBe('en');
    expect(text).toContain('Last year you sold 3 times the jaggery. You have 4 kg.');
    opts.onEnd();
    expect(isBriefingPlaying()).toBe(false);
  });

  it('stop cancels speech; a stale end from the earlier play does not stop a newer one', async () => {
    getBriefing.mockResolvedValue(briefing);
    await loadBriefing('shop');
    await playBriefing();
    const first = (speak.mock.calls[0] as [string, string, { onEnd: () => void }])[2];
    stopBriefing();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(isBriefingPlaying()).toBe(false);
    await playBriefing();
    first.onEnd(); // the cancelled utterance reports its end late
    expect(isBriefingPlaying()).toBe(true);
  });

  it('play loads first when asked by voice before the card has loaded', async () => {
    getBriefing.mockResolvedValue(briefing);
    useBriefingStore.setState({ shopId: 'shop' });
    await playBriefing();
    expect(getBriefing).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('changing language stops speech and speaks Tamil next time', async () => {
    getBriefing.mockResolvedValue(briefing);
    await loadBriefing('shop');
    await playBriefing();
    useBriefingStore.getState().setLang('ta');
    expect(isBriefingPlaying()).toBe(false);
    await playBriefing();
    const [text, lang] = speak.mock.calls.at(-1) as [string, string];
    expect(lang).toBe('ta');
    expect(text).toContain('இப்போது 4 கிலோ இருக்கு.');
  });

  it('falls back to English, text and speech, when the device has no voice for the language', async () => {
    getBriefing.mockResolvedValue(briefing);
    await loadBriefing('shop');
    useBriefingStore.getState().setLang('ta');
    hasVoice.mockReturnValue(false);
    await playBriefing();
    const [text, lang] = speak.mock.calls.at(-1) as [string, string];
    expect(lang).toBe('en');
    expect(text).toContain('You have 4 kg.');
    expect(useBriefingStore.getState()).toMatchObject({ lang: 'en', playing: true });
    expect(useBriefingStore.getState().notice).toMatch(/Playing in English/);

    hasVoice.mockReturnValue(null); // voice list not loaded yet: try the chosen language
    useBriefingStore.getState().setLang('hi');
    await playBriefing();
    expect((speak.mock.calls.at(-1) as [string, string])[1]).toBe('hi');
  });
});
