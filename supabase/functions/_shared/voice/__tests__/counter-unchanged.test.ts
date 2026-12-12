// Scan to bill touched shared language code (segment.ts scan filler, owner-phrases.ts exports,
// contracts). The counter must be completely unaffected: every utterance below, at the counter
// (no context.mode), on two catalogues, with and without a barcode, must give byte-identical intents
// and echo to the deployed commit 72f7370. The baseline JSON was produced by this same loop run on
// a checkout of 72f7370 (the text model mocked to answer nothing).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { VoiceRequestSchema } from '../../contracts/voice.ts';
import { makeAliases, makeCatalogue } from '../../lang/__fixtures__/catalogue.ts';
import { echoBrandItems, scanAliases, scanCatalogue } from '../../lang/__fixtures__/scan-catalogue.ts';
import { COUNTER_UTTERANCES } from '../__fixtures__/counter-utterances.ts';
import { clearCatalogueCache } from '../catalogue-cache.ts';
import { detectNewItem } from '../new-item.ts';
import { runPipeline } from '../pipeline.ts';
import { fakeClient, fetchMock, SHOP_ID, USER_ID } from './fake-backend.ts';

const BASELINE = JSON.parse(readFileSync(fileURLToPath(new URL('../__fixtures__/counter-baseline-72f7370.json', import.meta.url)), 'utf8')) as Record<string, unknown>;

it('counter utterances: byte-identical intents and echo to 72f7370', async () => {
  const out: Record<string, unknown> = {};
  for (const [name, cat, al] of [['main', makeCatalogue(), makeAliases()], ['scan', [...scanCatalogue(), ...echoBrandItems()], scanAliases()]] as const) {
    for (const text of COUNTER_UTTERANCES) {
      for (const barcode of [undefined, '6291007901085']) {
        clearCatalogueCache();
        const fb = fakeClient({ catalogue: [...cat], aliases: [...al] });
        const fm = fetchMock({ llm: () => [] });
        const request = VoiceRequestSchema.parse({ text, mode: 'owner', shop_id: SHOP_ID, today: '2026-12-11', language_hint: 'en', ui_language: 'en', ...(barcode ? { barcode } : {}), context: { open_bills: [1, 2], active_bill: 1 } });
        const res = await runPipeline({ client: fb.client, userId: USER_ID, request, env: { sarvamApiKey: 'k', openrouterApiKey: 'k', llmModels: ['m'], fetchImpl: fm.fetchImpl } });
        out[`${name}|${barcode ?? '-'}|${text}`] = { intents: res.response.intents, echo: res.response.echo_text, llm: fm.llmCalls() };
      }
    }
  }
  // New-item reply fix: the spoken reply of a new-item card changed (case 1), so utterances that say
  // "new item" are compared elsewhere; every other utterance is still byte-identical to the 72f7370
  // baseline (the baseline file itself is untouched).
  const isNew = (key: string): boolean => detectNewItem(key.split('|').slice(2).join('|')) !== null;
  const keep = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !isNew(k)));
  expect(JSON.stringify(keep(out), null, 1)).toBe(JSON.stringify(keep(BASELINE), null, 1));
});

