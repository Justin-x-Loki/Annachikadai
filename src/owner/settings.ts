// Owner settings actions (round 4, migration 0015): pure validation + the save calls the Settings
// screen, the first-run screen and the voice track use. No React here.
import type { Language } from '@shared/contracts/types.ts';

import { updateShopSettings, type OwnerShop } from '@/lib/db.ts';
import { setUiLanguage } from '@/lib/i18n.ts';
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

function apply(shop: OwnerShop): OwnerShop {
  useSession.getState().setShop(shop);
  if (shop.ui_language) {
    setUiLanguage(shop.ui_language);
    useBriefingStore.getState().setLang(shop.ui_language);
  }
  return shop;
}

/** Saves the owner's language (also stamps onboarded_at the first time) and switches the UI. */
export async function saveOwnerLanguage(lang: Language): Promise<OwnerShop> {
  return apply(await withTimeout(updateShopSettings({ ui_language: lang })));
}

/** Saves any of language / UPI ID / shop name. Validates the UPI ID before calling the server. */
export async function saveShopSettings(input: {
  ui_language?: Language;
  upi_vpa?: string;
  name?: string;
}): Promise<OwnerShop> {
  if (input.upi_vpa !== undefined && !isValidUpiVpa(input.upi_vpa)) {
    throw new Error('invalid UPI ID');
  }
  return apply(
    await withTimeout(
      updateShopSettings({
        ...input,
        upi_vpa: input.upi_vpa?.trim(),
        name: input.name?.trim() || undefined,
      }),
    ),
  );
}
