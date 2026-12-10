// Dev page /dev/voice: record -> WAV -> `voice` Edge Function, plus the Sarvam STT spike. Web only.
import type { Language } from '@shared/contracts/types.ts';
import type { VoiceMode, VoiceRequest } from '@shared/contracts/voice.ts';
import { FunctionRegion } from '@supabase/supabase-js';
import { Link } from 'expo-router';
import { createElement, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { supabase, SUPABASE_REGION } from '@/lib/supabase';
import { createTts } from '@/voice/tts';
import { TalkButton } from '@/voice/TalkButton';
import { bytesToBase64 } from '@/voice/wav';
import { fonts } from '@/ui';

type Auth = 'loading' | 'none' | 'ready';
const region = SUPABASE_REGION as FunctionRegion | undefined;

async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

function pickLang(language: unknown): Language {
  const l = typeof language === 'string' ? language.toLowerCase().slice(0, 2) : '';
  return l === 'ta' || l === 'hi' ? l : 'en';
}

export default function DevVoice() {
  const [auth, setAuth] = useState<Auth>('loading');
  const [shopId, setShopId] = useState<string | null>(null);
  const [shopNote, setShopNote] = useState('');
  const [mode, setMode] = useState<VoiceMode>('owner');
  const [busy, setBusy] = useState(false);
  const [clip, setClip] = useState<{ blob: Blob; url: string; ms: number } | null>(null);
  const [output, setOutput] = useState('');
  const [sttOut, setSttOut] = useState('');
  const tts = useMemo(() => {
    try {
      return createTts();
    } catch {
      return null;
    }
  }, []);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase.auth.getSession();
      const user = data.session?.user;
      if (cancelled) return;
      if (!user) {
        setAuth('none');
        return;
      }
      const prof = await supabase
        .from('profiles')
        .select('shop_id')
        .eq('user_id', user.id)
        .maybeSingle();
      let id = prof.data?.shop_id ?? null;
      let note = id ? 'shop from your profile' : '';
      if (!id) {
        const shop = await supabase
          .from('shops')
          .select('id')
          .eq('is_test', false)
          .limit(1)
          .maybeSingle();
        id = shop.data?.id ?? null;
        note = id ? 'first non-test shop' : 'no shop found';
      }
      if (cancelled) return;
      setShopId(id);
      setShopNote(note);
      setAuth('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      tts?.cancel();
    },
    [tts],
  );

  if (Platform.OS !== 'web') {
    return <Text style={styles.p}>The voice dev page is web only.</Text>;
  }
  if (auth === 'loading') return <Text style={styles.p}>Loading…</Text>;
  if (auth === 'none') {
    return (
      <View style={styles.page}>
        <Text style={styles.h1}>Sign in first</Text>
        <Link href="/" style={styles.link}>
          Go to sign in
        </Link>
      </View>
    );
  }

  const invokeVoice = async (body: VoiceRequest) => {
    setBusy(true);
    const t0 = performance.now();
    try {
      const { data, error } = await supabase.functions.invoke('voice', { body, region });
      const ms = Math.round(performance.now() - t0);
      if (error) {
        let detail: unknown = error.message;
        const ctx = (error as { context?: Response }).context;
        if (ctx && typeof ctx.text === 'function')
          detail = await ctx.text().catch(() => error.message);
        setOutput(`ERROR (${ms} ms): ${String(detail)}`);
        return;
      }
      setOutput(`round trip ${ms} ms\n${JSON.stringify(data, null, 2)}`);
      const echo = (data as { echo_text?: string } | null)?.echo_text;
      const lang = pickLang((data as { language?: string | null } | null)?.language);
      if (echo) tts?.speak(echo, lang);
    } catch (e) {
      setOutput(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const onAudio = async (blob: Blob) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(blob);
    urlRef.current = url;
    setClip({ blob, url, ms: Math.round(((blob.size - 44) / 32000) * 1000) });
    if (!shopId) {
      setOutput('No shop_id available; cannot call voice.');
      return;
    }
    await invokeVoice({
      audio_base64: await blobToBase64(blob),
      audio_mime: 'audio/wav',
      mode,
      shop_id: shopId,
      context: { open_bills: [] },
    });
  };

  const onText = async (text: string) => {
    if (!shopId) {
      setOutput('No shop_id available; cannot call voice.');
      return;
    }
    await invokeVoice({ text, mode, shop_id: shopId, context: { open_bills: [] } });
  };

  const sendStt = async () => {
    if (!clip) return;
    setBusy(true);
    try {
      const audio_base64 = await blobToBase64(clip.blob);
      const t0 = performance.now();
      const { data, error } = await supabase.functions.invoke('voice', {
        body: { spike: 'stt', audio_base64 },
        region,
      });
      const total = Math.round(performance.now() - t0);
      if (error) {
        setSttOut(`ERROR: ${error.message}`);
        return;
      }
      const d = data as { ms?: number; status?: number; result?: { transcript?: string } | string };
      const transcript =
        typeof d.result === 'object' ? (d.result?.transcript ?? '') : String(d.result ?? '');
      setSttOut(
        `transcript: ${transcript}\nSarvam ${d.ms ?? '?'} ms (status ${d.status ?? '?'}), round trip ${total} ms\n${JSON.stringify(d.result, null, 2)}`,
      );
    } catch (e) {
      setSttOut(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.h1}>Voice dev page</Text>
      <Text style={styles.p}>
        shop_id: {shopId ?? 'none'} ({shopNote}) · region: {SUPABASE_REGION ?? 'default'}
      </Text>

      <View style={styles.row}>
        {(['owner', 'customer'] as const).map((m) => (
          <Pressable
            key={m}
            onPress={() => setMode(m)}
            style={[styles.chip, mode === m && styles.chipOn]}
          >
            <Text style={[styles.chipText, mode === m && styles.chipTextOn]}>{m}</Text>
          </Pressable>
        ))}
      </View>

      <TalkButton onAudio={onAudio} onText={onText} busy={busy} />

      {clip ? (
        <View style={styles.box}>
          <Text style={styles.p}>
            WAV: {(clip.ms / 1000).toFixed(2)} s, {(clip.blob.size / 1024).toFixed(1)} KB,{' '}
            {clip.blob.type}
          </Text>
          {createElement('audio', { controls: true, src: clip.url, style: { width: '100%' } })}
          <Pressable onPress={sendStt} disabled={busy} style={[styles.btn, busy && styles.btnOff]}>
            <Text style={styles.btnText}>Send to Sarvam (stt spike)</Text>
          </Pressable>
          {sttOut ? <Text style={styles.pre}>{sttOut}</Text> : null}
        </View>
      ) : null}

      {output ? <Text style={styles.pre}>{output}</Text> : null}
      <View style={styles.row}>
        <Pressable
          onPress={() => tts?.speak('Bill 1, 3 items, 412 rupees', 'en')}
          style={styles.btn}
        >
          <Text style={styles.btnText}>Test speak (en)</Text>
        </Pressable>
        <Pressable onPress={() => tts?.cancel()} style={styles.btn}>
          <Text style={styles.btnText}>Stop speech</Text>
        </Pressable>
      </View>
      <Link href="/" style={styles.link}>
        Home
      </Link>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    padding: 16,
    gap: 14,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    backgroundColor: '#FFFFFF',
  },
  h1: { fontFamily: fonts.body, fontSize: 30, fontWeight: '800', color: '#0F172A' },
  p: { fontFamily: fonts.body, fontSize: 18, color: '#0F172A' },
  link: { fontFamily: fonts.body, fontSize: 22, color: '#1D4ED8', textDecorationLine: 'underline' },
  row: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  chip: {
    paddingVertical: 12,
    paddingHorizontal: 22,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: '#334155',
  },
  chipOn: { backgroundColor: '#0F172A' },
  chipText: { fontFamily: fonts.body, fontSize: 20, color: '#0F172A', fontWeight: '700' },
  chipTextOn: { color: '#FFFFFF' },
  box: { gap: 10, padding: 12, borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 12 },
  btn: { paddingVertical: 14, paddingHorizontal: 18, borderRadius: 12, backgroundColor: '#1D4ED8' },
  btnOff: { backgroundColor: '#94A3B8' },
  btnText: { fontFamily: fonts.body, color: '#FFFFFF', fontSize: 20, fontWeight: '700' },
  pre: {
    fontFamily: 'monospace',
    fontSize: 15,
    color: '#0F172A',
    backgroundColor: '#F1F5F9',
    padding: 12,
    borderRadius: 8,
  },
});
