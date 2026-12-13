// Owner settings actions (round 4, migration 0015): pure validation + the save calls the Settings
// screen, the first-run screen and the voice track use. No React here.
import type { Language } from '@shared/contracts/types.ts';

import { updateShopSettings, type OwnerShop } from '@/lib/db.ts';
import { resolveShopLanguage, saveOwnerLanguageChoice } from '@/lib/i18n.ts';
import { useBriefingStore } from '@/owner/briefingStore.ts';
import { useSession } from '@/session/store.ts';

import { withTimeout } from './rpcTimeout.ts';

/** Same rule as the database (0015): ^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$ */
export const UPI_VPA_RE = /^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$/;

export function isValidUpiVpa(vpa: string): boolean {
  return UPI_VPA_RE.test(vpa.trim());
}

/** Demo shops ship with UPI IDs like demo.mylapore@okaxis: payments to them would fail. */
export function isDemoUpi(vpa: string | null | undefined): boolean {
  return !!vpa && vpa.trim().toLowerCase().startsWith('demo.');
}

/**
 * Saves the language on this device only and switches the screens, spoken replies and briefing.
 * The shop is not touched: other devices signed in to it keep their own language.
 */
export function saveOwnerLanguage(lang: Language): void {
  saveOwnerLanguageChoice(lang);
  useBriefingStore.getState().setLang(lang);
}

/**
 * First run: marks the shop as onboarded, then keeps `lang` on this device. The database stamps
 * onboarded_at only when it is sent a language (0015), so it gets the shop's current default back,
 * never the pick: that would change the language of every other device without a choice.
 */
export async function finishOnboarding(lang: Language): Promise<void> {
  const { shop } = useSession.getState();
  const saved = await withTimeout(updateShopSettings({ ui_language: resolveShopLanguage(shop) }));
  saveOwnerLanguage(lang);
  useSession.getState().setShop(saved);
}

/** Saves the shop's UPI ID and / or name. Validates the UPI ID before calling the server. */
export async function saveShopSettings(input: {
  upi_vpa?: string;
  name?: string;
}): Promise<OwnerShop> {
  if (input.upi_vpa !== undefined && !isValidUpiVpa(input.upi_vpa)) {
    throw new Error('invalid UPI ID');
  }
  const shop = await withTimeout(
    updateShopSettings({
      upi_vpa: input.upi_vpa?.trim(),
      name: input.name?.trim() || undefined,
    }),
  );
  useSession.getState().setShop(shop);
  return shop;
}
