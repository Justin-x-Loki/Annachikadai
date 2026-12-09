// Briefing state shared by the counter card and by voice ("briefing sollu" / "chup"): one place
// that loads get_briefing, builds the script and drives text-to-speech.
import type { Language, Uuid } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { getBriefing } from '@/lib/db.ts';
import type { Briefing } from '@/lib/rpcTypes.ts';
import { createTts } from '@/voice/tts';
import type { Tts } from '@/voice/types.ts';

import { buildBriefingScript, type BriefingScript } from './briefing.ts';

export type BriefingStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface BriefingState {
  shopId: Uuid | null;
  status: BriefingStatus;
  briefing: Briefing | null;
  error: string | null;
  lang: Language;
  playing: boolean;
  /** One-line message for the card (for example the English fallback). */
  notice: string | null;
  /** Fetches the briefing for the owner's shop. Keeps the previous one on screen while loading. */
  load(shopId: Uuid): Promise<void>;
  setLang(lang: Language): void;
  /** Speaks the script in the current language. Loads the briefing first when there is none. */
  play(): Promise<void>;
  stop(): void;
}

let tts: Tts | null | undefined;
function getTts(): Tts | null {
  if (tts === undefined) {
    try {
      tts = createTts();
    } catch {
      tts = null; // native build: no text-to-speech yet
    }
  }
  return tts;
}

/** Each play gets a number; an older utterance ending must not flip the newer one to "stopped". */
let playSeq = 0;
let loadSeq = 0;

export const useBriefingStore = create<BriefingState>((set, get) => ({
  shopId: null,
  status: 'idle',
  briefing: null,
  error: null,
  lang: 'en',
  playing: false,
  notice: null,

  async load(shopId) {
    const mine = ++loadSeq;
    const other = get().shopId !== shopId;
    if (other) get().stop();
    set({ shopId, status: 'loading', error: null, ...(other ? { briefing: null } : {}) });
    try {
      const briefing = await getBriefing({ p_shop_id: shopId });
      if (mine === loadSeq) set({ briefing, status: 'ready' });
    } catch (e) {
      if (mine === loadSeq) set({ status: 'error', error: e instanceof Error ? e.message : 'Could not load the briefing' });
    }
  },

  setLang(lang) {
    if (lang === get().lang) return;
    get().stop();
    set({ lang, notice: null });
  },

  async play() {
    const { shopId } = get();
    if (!get().briefing && shopId) await get().load(shopId);
    const { briefing } = get();
    const voice = getTts();
    if (!briefing || !voice) return;
    // A device without a Tamil or Hindi voice would stay silent: fall back to English, text included.
    let { lang } = get();
    if (lang !== 'en' && voice.hasVoice?.(lang) === false) {
      lang = 'en';
      set({ lang, notice: 'No voice for that language on this device. Playing in English.' });
    }
    const mine = ++playSeq;
    set({ playing: true });
    voice.speak(buildBriefingScript(briefing, lang).speech, lang, {
      onEnd: () => {
        if (mine === playSeq) set({ playing: false });
      },
    });
  },

  stop() {
    playSeq++;
    if (get().playing) getTts()?.cancel();
    set({ playing: false });
  },
}));

/** The script for the loaded briefing in the chosen language, or null while there is none. */
export function selectBriefingScript(s: Pick<BriefingState, 'briefing' | 'lang'>): BriefingScript | null {
  return s.briefing ? buildBriefingScript(s.briefing, s.lang) : null;
}

// Plain functions for callers outside React (voice intents).
export const loadBriefing = (shopId: Uuid) => useBriefingStore.getState().load(shopId);
export const playBriefing = () => useBriefingStore.getState().play();
export const stopBriefing = () => useBriefingStore.getState().stop();
export const isBriefingPlaying = () => useBriefingStore.getState().playing;
