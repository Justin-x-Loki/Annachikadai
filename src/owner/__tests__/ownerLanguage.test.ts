// The app language belongs to the device; the shop name and UPI ID belong to the shop.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getUiLanguage, resolveOwnerLanguage, setUiLanguage } from '@/lib/i18n.ts';

const updateShopSettings = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ shop: null as unknown, setShop: vi.fn() }));

vi.mock('@/lib/db.ts', () => ({ updateShopSettings, getBriefing: vi.fn() }));
vi.mock('@/session/store.ts', () => ({ useSession: { getState: () => session } }));
vi.mock('@/voice/tts', () => ({ createTts: () => ({ speak: vi.fn(), cancel: vi.fn() }) }));

const { finishOnboarding, saveOwnerLanguage, saveShopSettings } = await import('../settings.ts');
const { useBriefingStore } = await import('../briefingStore.ts');

const shop = {
  id: 's', name: 'S', area: 'A', upi_vpa: 'me@okaxis', languages: ['ta', 'en'] as ('ta' | 'en')[], is_test: false,
  ui_language: null, onboarded_at: null, settings_available: true,
};

beforeEach(() => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  });
  updateShopSettings.mockReset();
  session.shop = shop;
  session.setShop.mockReset();
  setUiLanguage('en');
  useBriefingStore.setState({ lang: 'en' });
});
afterEach(() => vi.unstubAllGlobals());

describe('owner language', () => {
  it('Settings: kept on the device, the shop is not written', () => {
    saveOwnerLanguage('hi');
    expect(updateShopSettings).not.toHaveBeenCalled();
    expect(getUiLanguage()).toBe('hi');
    expect(useBriefingStore.getState().lang).toBe('hi');
    expect(resolveOwnerLanguage(shop)).toBe('hi');
  });

  it('first run: stamps the shop with its own default, keeps the pick on the device', async () => {
    const saved = { ...shop, ui_language: 'ta', onboarded_at: '2026-12-12T00:00:00Z' };
    updateShopSettings.mockResolvedValue(saved);
    await finishOnboarding('hi');
    expect(updateShopSettings).toHaveBeenCalledWith({ ui_language: 'ta' });
    expect(session.setShop).toHaveBeenCalledWith(saved);
    expect(getUiLanguage()).toBe('hi');
    expect(resolveOwnerLanguage(shop)).toBe('hi');
  });

  it('first run that fails to save leaves the device without a choice', async () => {
    updateShopSettings.mockRejectedValue(new Error('offline'));
    await expect(finishOnboarding('hi')).rejects.toThrow('offline');
    expect(resolveOwnerLanguage(shop)).toBe('ta');
    expect(session.setShop).not.toHaveBeenCalled();
  });

  it('saving the shop name does not pull in a language another device stored on the shop', async () => {
    saveOwnerLanguage('en');
    const saved = { ...shop, name: 'New', ui_language: 'hi' };
    updateShopSettings.mockResolvedValue(saved);
    await saveShopSettings({ name: ' New ' });
    expect(updateShopSettings).toHaveBeenCalledWith({ upi_vpa: undefined, name: 'New' });
    expect(session.setShop).toHaveBeenCalledWith(saved);
    expect(getUiLanguage()).toBe('en');
    expect(resolveOwnerLanguage(saved as never)).toBe('en');
  });
});
