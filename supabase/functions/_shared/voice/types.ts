// Types shared by the voice pipeline modules (prompt, validate, echo-text, pipeline).
import type { Candidate, Command, ItemRole, NewProductDraft, ParsedQuantity, SizeHint } from '../contracts/lang.ts';
import type { BillNo, Unit } from '../contracts/types.ts';
import type { PackDoubt } from './pack-doubt.ts';
import type { LineMatches } from './remove-lines.ts';

/** A matcher candidate plus what the LLM needs to pick it: the line quantity and the shop's rate. */
export interface CandidateLine extends Candidate {
  qty: number;
  unit: Unit;
  price_paise: number;
  /** Live fixes 4 and 5: the amount heard does not fit this item's packs; asked, never billed. */
  pack_doubt?: PackDoubt;
}

export interface ItemSegmentInfo {
  type: 'item';
  /** Position in spoken order across ALL segments (commands included). */
  index: number;
  raw: string;
  quantity: ParsedQuantity;
  size_hint: SizeHint | null;
  candidates: CandidateLine[];
  /** The words that name the product; '' when the chunk was only a number. */
  product_phrase?: string;
  /** The number heard cannot be an item quantity (bare number >= 1000, or any quantity > 200). */
  qty_suspect?: boolean;
  /** No candidate, or top score < 0.5: the LLM may pick from the catalogue digest for this segment. */
  weak?: boolean;
  /** Owner mode: a stock question or a stock receipt, resolved without the LLM (see validate.ts). */
  role?: ItemRole;
  /** Round 4, role 'set_price': the rate heard (paise). Empty product_phrase = the last item. */
  price_paise?: number;
  /** Round 4: expiry heard for a receipt / new product ('YYYY-MM-DD'). */
  expiry?: string;
  /** Round 4, role 'add_product': the details heard. Candidates are matches of its name. */
  new_product?: NewProductDraft;
  /** Round 4: named only by "idha" / "this": the camera (request image) names the product. */
  deictic?: boolean;
  /** Scan-fix: the quantity heard is not trustworthy ("fifty fifty", two different numbers for the
   *  same item): it is never written, the owner is asked. */
  qty_doubt?: true;
  /** Scan-fix: extra chips for a doubtful quantity, e.g. a "50-50" biscuit when "fifty fifty" was heard. */
  doubt_options?: { shop_product_id: string; label: string }[];
  /** Scan-fix: the barcode in view names this item, but the words named another: ask which. */
  conflict?: CandidateLine;
  /** Scan follow-up: a barcode carried by the question this utterance answered (context.pending);
   *  the receipt / question made from this segment carries it so the app can save it on the item. */
  pending_gtin?: string;
  /** Scan follow-up: the words fit several catalogue items ("milk"): never written without a pick. */
  generic?: true;
  /** Scan to bill: a doubled number right after the product words ("Britannia fifty fifty") that no
   *  catalogue item has in its name: it may be the name of an item the shop does not have yet, so
   *  the match is not certain and the question offers "say 'new item'". */
  name_number?: true;
  /** Reliability fix 1: the words named an item whose NAME holds numbers ("Britannia fifty fifty" =
   *  "Britannia 50-50"); those numbers are the name, `quantity` is only the separate number said. */
  number_named?: true;
  /** Live fix 3 / 5: a pack size was said ("Idhayam 1 litre") and the best match is not sold in it. */
  other_pack?: true;
  /** Role 'set_price', loose item: the rate was said for something other than one kilo / litre. */
  part_rate?: true;
  /** The item is certain but the amount is not (or plain "oil" was said): the question to ask. */
  pack_doubt?: PackDoubt;
  /** Role 'remove': the bill lines the words name (remove-lines.ts) and the bill said with them. */
  on_bill?: LineMatches;
  remove_bill?: BillNo;
}

export interface CommandSegmentInfo {
  type: 'command';
  index: number;
  raw: string;
  command: Command;
}

export type SegmentInfo = ItemSegmentInfo | CommandSegmentInfo;

/** One tool call exactly as the LLM proposed it (arguments parsed, or undefined when unparseable). */
export interface ProposedCall {
  name: string;
  args: unknown;
  /** False when the arguments string was not valid JSON. */
  parsed: boolean;
}
