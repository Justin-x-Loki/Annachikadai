// Full-screen live camera for "Scan item" (round 4, web): rear camera through getUserMedia
// (HTTPS or localhost only), the talk control on top so the owner can point and speak, and a
// getFrame() seam for the voice track (see cameraTypes.ts). No server call here.
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';

import { useT, type MsgKey } from '@/lib/i18n';
import { colors, fonts, fontSize, Icon, PressableScale, radius, space, useTalkTexts } from '@/ui';
import { BARCODE_SCAN_INTERVAL_MS, BarcodeDebouncer } from '@/voice/barcodeDebounce';
import { createBarcodeDetector } from '@/voice/barcodeDetector';
import { TalkButton } from '@/voice/TalkButton';

import {
  cameraErrorProblem,
  cameraProblem,
  fitWithin,
  type CameraProblem,
  type CameraSheetProps,
} from './cameraTypes';
import { useOwnerVoice } from './ownerVoice';

export type { CameraSheetHandle, CameraSheetProps } from './cameraTypes';

const PROBLEM_TEXT: Record<CameraProblem, MsgKey> = {
  insecure: 'scan.insecure',
  unsupported: 'scan.unsupported',
  denied: 'scan.denied',
  no_camera: 'scan.noCamera',
  failed: 'scan.failed',
};

export function CameraSheet(props: CameraSheetProps) {
  return (
    <Modal visible={props.visible} animationType="fade" onRequestClose={props.onClose}>
      {props.visible ? <Live {...props} /> : null}
    </Modal>
  );
}

function initialProblem(): CameraProblem | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'unsupported';
  return cameraProblem({
    isSecureContext: window.isSecureContext,
    hostname: window.location?.hostname,
    hasGetUserMedia: typeof navigator.mediaDevices?.getUserMedia === 'function',
  });
}

function Live({ onClose, onAudio, busy, children, hint, onTalkStart, onBarcode, ref }: CameraSheetProps) {
  const t = useT();
  const talkTexts = useTalkTexts();
  const voiceBusy = useOwnerVoice((s) => s.busy);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [problem, setProblem] = useState<CameraProblem | null>(initialProblem);
  const [live, setLive] = useState(false);
  const debouncer = useRef(new BarcodeDebouncer());
  const onBarcodeRef = useRef(onBarcode);
  useEffect(() => {
    onBarcodeRef.current = onBarcode;
  }, [onBarcode]);
  const scanning = typeof onBarcode === 'function';

  useEffect(() => {
    if (problem) return;
    let stream: MediaStream | null = null;
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      })
      .then(async (s) => {
        if (cancelled) {
          s.getTracks().forEach((tr) => tr.stop());
          return;
        }
        stream = s;
        const v = videoRef.current;
        if (v) {
          v.srcObject = s;
          await v.play().catch(() => undefined);
        }
        setLive(true);
      })
      .catch((e: unknown) => {
        if (!cancelled) setProblem(cameraErrorProblem(e));
      });
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [problem]);

  // Barcodes while the preview is live: one detection at a time, about 5 a second, each result
  // validated; a code counts after two reads in a row and is dropped once out of view for 8 s.
  useEffect(() => {
    if (!live || !scanning) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let shown: string | null = null;
    const deb = debouncer.current;
    deb.reset();
    const emit = (code: string | null) => {
      if (code === shown) return;
      shown = code;
      onBarcodeRef.current?.(code);
    };
    void createBarcodeDetector().then((det) => {
      if (stopped || !det) return;
      const tick = async () => {
        if (stopped) return;
        const t0 = Date.now();
        const v = videoRef.current;
        let code: string | null = null;
        if (v && v.videoWidth && document.visibilityState !== 'hidden') {
          code = (await det.detect(v).catch(() => null))?.gtin ?? null;
        }
        if (stopped) return;
        const now = Date.now();
        const accepted = deb.push(code, now);
        emit(accepted ?? deb.current(now));
        timer = setTimeout(() => void tick(), Math.max(0, BARCODE_SCAN_INTERVAL_MS - (Date.now() - t0)));
      };
      void tick();
    });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      deb.reset();
      if (shown) onBarcodeRef.current?.(null);
    };
  }, [live, scanning]);

  useImperativeHandle(
    ref,
    () => ({
      isLive: () => live,
      getBarcode: () => (scanning ? debouncer.current.current(Date.now()) : null),
      async getFrame() {
        const v = videoRef.current;
        if (!live || !v || !v.videoWidth) throw new Error(t('scan.failed'));
        const { w, h } = fitWithin(v.videoWidth, v.videoHeight);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error(t('scan.failed'));
        ctx.drawImage(v, 0, 0, w, h);
        return canvas.toDataURL('image/jpeg', 0.8).replace(/^data:image\/jpeg;base64,/, '');
      },
    }),
    [live, scanning, t],
  );

  return (
    <View style={styles.root} testID="camera-sheet">
      {problem ? null : (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
          data-testid="camera-video"
        />
      )}
      <View style={styles.top}>
        <Text style={styles.title} numberOfLines={2}>
          {t('scan.title')}
        </Text>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={t('scan.close')}
          onPress={onClose}
          style={styles.close}
          testID="camera-close"
        >
          <Icon name="x" size={28} color="#FFFFFF" strokeWidth={2.75} />
        </PressableScale>
      </View>

      <View style={styles.middle} pointerEvents="box-none">
        {problem ? (
          <View style={styles.problem} testID="camera-problem">
            <Icon name="camera" size={40} color="#FFFFFF" />
            <Text style={styles.problemText}>{t(PROBLEM_TEXT[problem])}</Text>
          </View>
        ) : !live ? (
          <Text style={styles.starting}>{t('scan.starting')}</Text>
        ) : (
          <View style={styles.frame} pointerEvents="none" />
        )}
      </View>

      <View style={styles.bottom}>
        {children}
        <Text style={styles.hint}>{hint ?? t('scan.hint')}</Text>
        <View style={styles.talk}>
          <TalkButton
            onAudio={onAudio ?? ((wav) => useOwnerVoice.getState().sendAudio(wav))}
            onPressStart={onTalkStart ?? (() => useOwnerVoice.getState().silence())}
            busy={busy ?? voiceBusy}
            texts={talkTexts}
            label={t('common.holdToTalk')}
            compact
            hideSpaceHint
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000', overflow: 'hidden' },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  title: {
    fontFamily: fonts.body,
    flex: 1,
    fontSize: fontSize.base,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  close: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg },
  frame: {
    width: '72%',
    maxWidth: 420,
    aspectRatio: 1,
    borderRadius: radius.xl,
    borderWidth: 3,
    borderColor: 'rgba(255,255,255,0.85)',
  },
  starting: { fontFamily: fonts.body, fontSize: fontSize.base, color: '#FFFFFF' },
  problem: {
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(8,58,68,0.9)',
    maxWidth: 420,
  },
  problemText: {
    fontFamily: fonts.body,
    fontSize: fontSize.base,
    fontWeight: '700',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  bottom: { gap: space.sm, padding: space.md, backgroundColor: 'rgba(0,0,0,0.45)' },
  hint: {
    fontFamily: fonts.body,
    fontSize: fontSize.small,
    fontWeight: '600',
    color: '#FFFFFF',
    textAlign: 'center',
  },
  talk: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    padding: space.sm,
  },
});
