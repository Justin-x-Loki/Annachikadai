import type { StockBand } from './contracts/types.ts';

/** Customer-facing availability band. Never expose the count itself (PRD CM-3). */
export function stockBand(stock: number, reorderLevel: number): StockBand {
  if (stock <= 0) return 'out_of_stock';
  if (stock <= reorderLevel) return 'few_left';
  return 'in_stock';
}
