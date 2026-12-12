// Clean "what I understood" line for the counter (audit 3.7): built from the resolved intents,
// so the projector shows "Bill 1 · 2 kg Sugar · 1 Fortune Rice Bran Oil 1 L" instead of the
// speech-to-text spelling ("sarkkarai"). The raw transcript is shown small and grey underneath.
import type { Intent } from '@shared/contracts/intents.ts';
import type { BillNo } from '@shared/contracts/types.ts';

import { lineQty, lineUnit } from '@/lib/lineQty';

import { isBillNo, type BillsState, type CatalogueIndex } from './applyIntents.ts';
import { t } from '@/lib/i18n.ts';

export function cleanName(name: string): string {
  return name.replace(/\s*\(loose\)\s*$/i, '').trim();
}

function qtyText(qty: number): string {
  return String(Math.round(qty * 1000) / 1000);
}

/**
 * @param intents   the validated intents of one utterance
 * @param catalogue the shop's items by shop_product_id
 * @param before    bill state before the intents were applied (names lines that get removed)
 * @param after     bill state after (gives the bill the items landed on)
 * @returns null when nothing in the utterance can be summarised (show the raw transcript then)
 */
export function summariseIntents(
  intents: readonly Intent[],
  catalogue: CatalogueIndex,
  before: BillsState,
  after: BillsState,
): string | null {
  const parts: string[] = [];
  let bill: BillNo | null = null;
  let billRelated = false;
  const seeBill = (n: number | undefined) => {
    billRelated = true;
    if (bill === null && n !== undefined && isBillNo(n)) bill = n;
  };
  const nameOf = (id: string): string | null => {
    const cat = catalogue.get(id);
    if (cat) return cleanName(cat.name);
    for (const b of Object.values(before.bills)) {
      const line = b?.lines.find((l) => l.line_id === id || l.shop_product_id === id);
      if (line) return cleanName(line.name);
    }
    return null;
  };

  for (const intent of intents) {
    switch (intent.type) {
      case 'switch_bill':
        seeBill(intent.bill_no);
        break;
      case 'add_items':
        for (const it of intent.items) {
          const cat = catalogue.get(it.shop_product_id);
          if (!cat) continue;
          seeBill(intent.bill_no);
          const qty = qtyText(lineQty(it, cat));
          const unit = lineUnit(cat);
          parts.push(unit === 'pcs' ? `${qty} ${cleanName(cat.name)}` : `${qty} ${unit} ${cleanName(cat.name)}`);
        }
        break;
      case 'remove_item': {
        seeBill(intent.bill_no);
        const name = intent.target === 'last' ? null : nameOf(intent.target);
        parts.push(name ? `remove ${name}` : 'remove last item');
        break;
      }
      case 'set_qty': {
        const name = nameOf(intent.shop_product_id);
        if (!name) break;
        seeBill(intent.bill_no);
        parts.push(`${name} × ${qtyText(intent.qty)}`);
        break;
      }
      case 'close_bill':
        seeBill(intent.bill_no);
        parts.push('close');
        break;
      case 'cancel_bill':
        seeBill(intent.bill_no);
        parts.push(t('heard.cancel'));
        break;
      case 'mark_order_ready':
        parts.push(t('heard.orderReady', { code: intent.order_code }));
        break;
      case 'pickup_order':
        parts.push(t('heard.orderPickup', { code: intent.order_code }));
        break;
      case 'mark_paid':
        parts.push(intent.mode_inferred ? t('heard.paid') : intent.mode === 'credit' ? t('pay.creditUnpaid') : t('heard.paidMode', { mode: intent.mode.toUpperCase() }));
        break;
      case 'query_stock': {
        const names = intent.shop_product_ids.map(nameOf).filter((n): n is string => n !== null);
        if (names.length > 0) parts.push(`stock? ${names.join(', ')}`);
        break;
      }
      case 'receive_stock': {
        const got = intent.items
          .map((it) => {
            const cat = catalogue.get(it.shop_product_id);
            if (!cat) return null;
            const unit = lineUnit(cat);
            return unit === 'pcs' ? `${qtyText(it.qty)} ${cleanName(cat.name)}` : `${qtyText(it.qty)} ${unit} ${cleanName(cat.name)}`;
          })
          .filter((t): t is string => t !== null);
        if (got.length > 0) parts.push(`stock in: ${got.join(', ')}`);
        break;
      }
      case 'briefing':
        parts.push(intent.action === 'play' ? 'briefing' : 'stop briefing');
        break;
      default:
        break; // clarifications show in their own card; customer-only intents never reach the counter
    }
  }

  if (billRelated) {
    const n = bill ?? after.active;
    if (n !== null) parts.unshift(t('common.billNo', { n }));
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}
