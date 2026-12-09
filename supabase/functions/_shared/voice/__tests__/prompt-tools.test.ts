import { describe, expect, it } from 'vitest';

import { CUSTOMER_INTENTS, OWNER_INTENTS } from '../../contracts/intents.ts';
import { corsHeaders, isAllowedOrigin, parseExtraOrigins } from '../cors.ts';
import { buildEcho } from '../echo-text.ts';
import { systemPrompt, userPrompt } from '../prompt.ts';
import { toolsFor } from '../tools.ts';
import { byId, segmentsFor } from './helpers.ts';

describe('tools', () => {
  it('has exactly one tool per intent allowed in the mode', () => {
    expect(toolsFor('owner').map((t) => t.function.name)).toEqual([...OWNER_INTENTS]);
    expect(toolsFor('customer').map((t) => t.function.name)).toEqual([...CUSTOMER_INTENTS]);
  });

  it('generates object schemas without the discriminator', () => {
    for (const t of [...toolsFor('owner'), ...toolsFor('customer')]) {
      const p = t.function.parameters as { type?: string; properties?: Record<string, unknown>; $schema?: string };
      expect(p.type).toBe('object');
      expect(p.$schema).toBeUndefined();
      expect(p.properties?.type).toBeUndefined();
    }
  });

  it('add_items schema matches the contract (items required, no alternatives, unit enum)', () => {
    const t = toolsFor('owner').find((x) => x.function.name === 'add_items');
    const p = t?.function.parameters as {
      required: string[];
      properties: Record<string, { items?: { properties: Record<string, { enum?: string[] }> } }>;
    };
    expect(p.required).toEqual(['items']);
    expect(Object.keys(p.properties).sort()).toEqual(['bill_no', 'items']);
    expect(p.properties.items?.items?.properties.unit?.enum).toEqual(['kg', 'g', 'l', 'ml', 'pcs']);
  });

  it('bill_no is bounded 1..5 in the schema', () => {
    const t = toolsFor('owner').find((x) => x.function.name === 'switch_bill');
    const p = t?.function.parameters as { properties: { bill_no: { minimum: number; maximum: number } } };
    expect(p.properties.bill_no.minimum).toBe(1);
    expect(p.properties.bill_no.maximum).toBe(5);
  });
});

describe('prompt', () => {
  it('system prompt is stable, mode-specific, and carries the rules', () => {
    const owner = systemPrompt('owner');
    expect(owner).toBe(systemPrompt('owner'));
    expect(owner).toContain('"<target> <action> <details>"');
    expect(owner).toContain('Use ONLY shop_product_id values');
    expect(owner).toContain('rendu');
    expect(owner).toContain('Sticky bill');
    expect(systemPrompt('customer')).toContain('query_stock');
    expect(systemPrompt('customer')).not.toBe(owner);
  });

  it('puts per-request context and candidates in the user message, none in the system prompt', () => {
    const segments = segmentsFor('Bill 1, rendu kilo sakkarai');
    const user = userPrompt({
      mode: 'owner',
      transcript: 'Bill 1, rendu kilo sakkarai',
      context: { open_bills: [1], active_bill: 1 },
      segments,
    });
    expect(user).toContain('Active bill: 1');
    expect(user).toContain('id=sp-sugar');
    expect(user).toContain('COMMAND (already handled');
    expect(systemPrompt('owner')).not.toContain('sp-sugar');
  });

  it('renders the user message with candidates', () => {
    const user = userPrompt({
      mode: 'owner',
      transcript: 'chhota Surf',
      context: { open_bills: [] },
      segments: segmentsFor('chhota Surf'),
    });
    expect(user).toMatch(/^Active bill: none\. Open bills: none\.\nSegments \(spoken order\):\n\[0\] ITEM "chhota Surf"/);
    expect(user).toContain('size: smallest');
    expect(user).toContain('- id=sp-surf500 | Surf Excel 500 g | ₹110 | score ');
    expect(user.endsWith('Utterance: chhota Surf')).toBe(true);
  });
});

describe('echo-text', () => {
  it('owner: "Bill 1, 2 items, ₹233"-style summary including earlier lines', () => {
    const echo = buildEcho({
      mode: 'owner',
      language: 'en',
      byId,
      context: {
        open_bills: [1],
        active_bill: 1,
        bill_lines: [{ bill_no: 1, lines: [{ shop_product_id: 'sp-sugar', name: 'Sugar', qty: 2 }] }],
      },
      intents: [{ type: 'add_items', items: [{ shop_product_id: 'sp-fortune1', qty: 1, unit: 'pcs', spoken: 'x', confidence: 0.9 }] }],
    });
    // 2 kg sugar at 44 + 1 Fortune 1 L at 145
    expect(echo).toBe('Bill 1, 2 items, ₹233');
  });

  it('owner: cancel and order ready', () => {
    const echo = buildEcho({
      mode: 'owner',
      language: 'en',
      byId,
      context: { open_bills: [] },
      intents: [
        { type: 'cancel_bill', bill_no: 2 },
        { type: 'mark_order_ready', order_code: '4821' },
      ],
    });
    expect(echo).toBe('Bill 2 cancelled. Order 4821 ready');
  });

  it('customer: out-of-stock answer with a substitute', () => {
    const echo = buildEcho({
      mode: 'customer',
      language: 'en',
      byId,
      context: { open_bills: [] },
      intents: [{ type: 'query_stock', shop_product_ids: ['sp-fortune1'] }],
      stockAnswers: [
        {
          shop_product_id: 'sp-fortune1',
          name: 'Fortune Sunflower Oil 1 L',
          price_paise: 14500,
          stock_band: 'out_of_stock',
          substitutes: [
            { shop_product_id: 'sp-goldwinner', name: 'Gold Winner Sunflower Oil 1 L', price_paise: 15000, price_diff_paise: 500, stock_band: 'in_stock' },
          ],
        },
      ],
    });
    expect(echo).toBe('Fortune Sunflower Oil 1 L: out of stock, ₹145. Try: Gold Winner Sunflower Oil 1 L, ₹150');
  });
});

describe('cors', () => {
  it('allows any localhost / 127.0.0.1 port and the extra list, nothing else', () => {
    expect(isAllowedOrigin('http://localhost:8082')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:19006')).toBe(true);
    expect(isAllowedOrigin('https://localhost:8081')).toBe(false);
    expect(isAllowedOrigin('http://localhost.evil.com')).toBe(false);
    const extra = parseExtraOrigins(' https://annachikadai.vercel.app/, https://b.example ');
    expect(extra).toEqual(['https://annachikadai.vercel.app', 'https://b.example']);
    expect(isAllowedOrigin('https://annachikadai.vercel.app', extra)).toBe(true);
    expect(corsHeaders('http://localhost:8082')['Access-Control-Allow-Origin']).toBe('http://localhost:8082');
    expect(corsHeaders('https://evil.com')['Access-Control-Allow-Origin']).toBeUndefined();
  });

  it('a request with no Origin (the Android app) gets plain headers and is not rejected', () => {
    // React Native's fetch sends no Origin header. CORS here is header-only: index.ts never refuses a
    // request for its origin, so the native app is served; it just gets no Allow-Origin back
    // (which only browsers check).
    const extra = parseExtraOrigins('https://annachikadai.vercel.app');
    for (const origin of [null, undefined, '']) {
      expect(isAllowedOrigin(origin, extra)).toBe(false);
      const h = corsHeaders(origin, extra);
      expect(h['Access-Control-Allow-Origin']).toBeUndefined();
      expect(h['Access-Control-Allow-Headers']).toContain('authorization');
      expect(h.Vary).toBe('Origin');
    }
  });
});
