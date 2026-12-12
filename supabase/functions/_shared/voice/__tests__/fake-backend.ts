// Test doubles for the pipeline: a fake caller-scoped Supabase client over the lang fixtures and a
// fetch mock that plays Sarvam and OpenRouter. No network.
import type { SupabaseClient } from '@supabase/supabase-js';
import { vi } from 'vitest';

import type { Alias, CatalogueItem } from '../../contracts/types.ts';
import { makeAliases, makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import type { ShopProductRow } from '../catalogue-cache.ts';
import { OPENROUTER_URL } from '../llm.ts';
import { SARVAM_URL } from '../stt.ts';

export const SHOP_ID = '11111111-1111-4111-8111-111111111111';
export const USER_ID = '22222222-2222-4222-8222-222222222222';
export const OTHER_SHOP_ID = '33333333-3333-4333-8333-333333333333';

export function toRow(c: CatalogueItem): ShopProductRow {
  return {
    id: c.shop_product_id,
    product_id: c.product_id,
    price_paise: c.price_paise,
    stock: c.stock,
    reorder_level: c.reorder_level,
    // Expiry columns (0016 / 0021) when the test gives them.
    ...('expires_on' in c ? { expires_on: c.expires_on, expiry_qty: (c as { expiry_qty?: number | null }).expiry_qty ?? null, next_expires_on: null } : {}),
    products: {
      sku: c.product_id,
      name: c.name,
      brand: c.brand,
      category: c.category,
      pack_size: c.pack_size,
      unit: c.unit,
      is_loose: c.is_loose,
      mrp_paise: c.mrp_paise,
      gtin: c.gtin ?? null,
    },
  };
}

export interface FakeBackend {
  client: SupabaseClient;
  /** Tables read, in order. */
  reads: string[];
}

/** A minimal chainable stand-in for the PostgREST builder: every filter returns the builder; awaiting it resolves the rows. */
export function fakeClient(
  opts: {
    catalogue?: CatalogueItem[];
    aliases?: Alias[];
    role?: 'owner' | 'customer';
    /** Rows of ANOTHER shop (shop_id OTHER_SHOP_ID), returned only when a query does not filter by shop. */
    foreign?: CatalogueItem[];
    /** Simulate a broken filter: a barcode query (products.gtin) also returns the foreign rows. */
    leakForeign?: boolean;
  } = {},
): FakeBackend {
  const catalogue = opts.catalogue ?? makeCatalogue();
  const aliases = opts.aliases ?? makeAliases();
  const reads: string[] = [];
  const rowsFor = (table: string, filters: { ids?: string[]; eq: Record<string, unknown> }): unknown[] => {
    if (table === 'shop_products') {
      const mine = catalogue.map((c) => ({ ...toRow(c), shop_id: SHOP_ID }));
      const theirs = (opts.foreign ?? []).map((c) => ({ ...toRow(c), shop_id: OTHER_SHOP_ID }));
      const leak = opts.leakForeign === true && 'products.gtin' in filters.eq;
      const pool = leak ? [...theirs, ...mine] : filters.eq.shop_id === OTHER_SHOP_ID ? theirs : filters.eq.shop_id === SHOP_ID ? mine : [...mine, ...theirs];
      return pool.filter(
        (r) => (!filters.ids || filters.ids.includes(r.id)) && (!('products.gtin' in filters.eq) || leak || (r.products as { gtin?: string | null }).gtin === filters.eq['products.gtin']),
      );
    }
    if (table === 'aliases') return aliases;
    return [];
  };
  const from = (table: string): unknown => {
    reads.push(table);
    const filters: { ids?: string[]; eq: Record<string, unknown> } = { eq: {} };
    const builder: Record<string, unknown> = {};
    for (const m of ['select', 'or', 'order', 'range', 'limit']) builder[m] = () => builder;
    builder.eq = (col: string, v: unknown) => {
      filters.eq[col] = v;
      if (col === 'products.gtin') reads.push(`gtin:${String(v)}`);
      return builder;
    };
    builder.in = (_col: string, ids: string[]) => {
      filters.ids = ids;
      return builder;
    };
    builder.maybeSingle = async () => ({
      data: table === 'profiles' ? { role: opts.role ?? 'owner', shop_id: opts.role === 'customer' ? null : SHOP_ID } : null,
      error: null,
    });
    builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve({ data: rowsFor(table, filters), error: null }).then(resolve, reject);
    return builder;
  };
  const client = { from, rpc: async () => ({ data: [], error: null }) } as unknown as SupabaseClient;
  return { client, reads };
}

export interface ToolCall {
  name: string;
  args: unknown;
}

export interface FetchMock {
  fetchImpl: typeof fetch;
  /** Request bodies sent to OpenRouter, parsed. */
  llmBodies: { model: string; messages: { role: string; content: unknown }[]; tools: unknown[] }[];
  /** Forms sent to Sarvam. */
  sttForms: FormData[];
  llmCalls: () => number;
  sttCalls: () => number;
}

/** `llm` answers each OpenRouter request with tool calls (or throws / returns a Response to simulate failures). */
export function fetchMock(opts: { transcript?: string; language?: string; llm?: (body: FetchMock['llmBodies'][number]) => ToolCall[] | Response } = {}): FetchMock {
  const llmBodies: FetchMock['llmBodies'] = [];
  const sttForms: FormData[] = [];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const u = String(url);
    if (u === SARVAM_URL) {
      sttForms.push(init?.body as FormData);
      return new Response(JSON.stringify({ transcript: opts.transcript ?? '', language_code: opts.language ?? 'ta-IN' }), { status: 200 });
    }
    if (u === OPENROUTER_URL) {
      const body = JSON.parse(String(init?.body)) as FetchMock['llmBodies'][number];
      llmBodies.push(body);
      const answer = opts.llm ? opts.llm(body) : [];
      if (answer instanceof Response) return answer;
      return new Response(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { tool_calls: answer.map((c) => ({ function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }],
        }),
        { status: 200 },
      );
    }
    throw new Error(`unexpected fetch: ${u}`);
  });
  return {
    fetchImpl: impl as unknown as typeof fetch,
    llmBodies,
    sttForms,
    llmCalls: () => llmBodies.length,
    sttCalls: () => sttForms.length,
  };
}

/** The user message of an OpenRouter request body. */
export function userMessage(body: FetchMock['llmBodies'][number]): string {
  return String(body.messages.find((m) => m.role === 'user')?.content ?? '');
}
