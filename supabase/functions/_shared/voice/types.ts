// Types shared by the voice pipeline modules (prompt, validate, echo-text, pipeline).
import type { Candidate, Command, ItemRole, NewProductDraft, ParsedQuantity, SizeHint } from '../contracts/lang.ts';
import type { Unit } from '../contracts/types.ts';

/** A matcher candidate plus what the LLM needs to pick it: the line quantity and the shop's rate. */
export interface CandidateLine extends Candidate {
  qty: number;
  unit: Unit;
  price_paise: number;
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
