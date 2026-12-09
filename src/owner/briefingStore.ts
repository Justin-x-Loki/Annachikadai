// Briefing state shared by the counter card and by voice ("briefing sollu" / "chup"): one place
// that loads get_briefing, builds the script and drives text-to-speech.
import type { Language, Uuid } from '@shared/contracts/types.ts';
import { create } from 'zustand';

import { getBriefing } from '@/lib/db.ts';
import { appStorage, type KeyValueStorage } from '@/lib/storage';
import type { Briefing } from '@/lib/rpcTypes.ts';
import { createTts } from '@/voice/tts';
import type { Tts } from '@/voice/types.ts';

import { buildBriefingScript, type BriefingScript } from './briefing.ts';
import { SLOW_NETWORK_MESSAGE, withTimeout } from './rpcTimeout.ts';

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
  /** IST day (YYYY-MM-DD) the briefing was last played for this shop; the card folds after that. */
  playedDay: string | null;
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

/** Today's calendar day in India (the briefing's day), YYYY-MM-DD. */
export function istDay(now: number = Date.now()): string {
  return new Date(now + 5.5 * 3600_000).toISOString().slice(0, 10);
}

const PLAYED_KEY = 'annachikadai.briefing.played';
function storage(): KeyValueStorage | null {
  return appStorage(); // localStorage on web (sync), AsyncStorage on native (async)
}
function readPlayed(shopId: Uuid): string | null | Promise<string | null> {
  try {
    return storage()?.getItem(`${PLAYED_KEY}:${shopId}`) ?? null;
  } catch {
    return null;
  }
}
function writePlayed(shopId: Uuid, day: string): void {
  try {
    void storage()?.setItem(`${PLAYED_KEY}:${shopId}`, day);
  } catch {
    /* storage full or blocked: the card just stays unfolded */
  }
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
  playedDay: null,

  async load(shopId) {
    const mine = ++loadSeq;
    const other = get().shopId !== shopId;
    if (other) get().stop();
    const played = readPlayed(shopId);
    const playedNow = typeof played === 'string' || played === null ? played : null;
    set({ shopId, status: 'loading', error: null, playedDay: playedNow, ...(other ? { briefing: null } : {}) });
    if (played instanceof Promise) {
      // Native: AsyncStorage answers later. Never overwrite a day set by a play in the meantime.
      void played.then((day) => {
        if (day && get().shopId === shopId && get().playedDay === null) set({ playedDay: day });
      });
    }
    try {
      const briefing = await withTimeout(getBriefing({ p_shop_id: shopId }));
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
    if (!briefing && voice && get().error === SLOW_NETWORK_MESSAGE) voice.speak(SLOW_NETWORK_MESSAGE, 'en');
    if (!briefing || !voice) return;
    // A device without a Tamil or Hindi voice would stay silent: fall back to English, text included.
    let { lang } = get();
    if (lang !== 'en' && voice.hasVoice?.(lang) === false) {
      lang = 'en';
      set({ lang, notice: 'No voice for that language on this device. Playing in English.' });
    }
    const mine = ++playSeq;
    const day = istDay();
    if (get().shopId) writePlayed(get().shopId as Uuid, day);
    set({ playing: true, playedDay: day });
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
/** True once the briefing was played today (IST): the counter then shows it as one row. */
export const selectPlayedToday = (s: Pick<BriefingState, 'playedDay'>) => s.playedDay === istDay();
