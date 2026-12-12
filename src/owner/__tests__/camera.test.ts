import { describe, expect, it } from 'vitest';

import { normalizeGtin } from '@shared/barcode.ts';

import { CAMERA_WAIT_MS, cameraStatus, cameraErrorProblem, cameraProblem, fitWithin, focusConstraints, supportsTorch, torchConstraints, typedGtin, videoConstraints } from '../cameraTypes.ts';

describe('camera helpers', () => {
  it('needs HTTPS or localhost, then getUserMedia', () => {
    expect(cameraProblem({ isSecureContext: false, hostname: '192.168.1.5', hasGetUserMedia: false })).toBe('insecure');
    expect(cameraProblem({ isSecureContext: false, hostname: 'localhost', hasGetUserMedia: true })).toBeNull();
    expect(cameraProblem({ isSecureContext: true, hostname: 'x.vercel.app', hasGetUserMedia: false })).toBe('unsupported');
    expect(cameraProblem({ isSecureContext: true, hostname: 'x.vercel.app', hasGetUserMedia: true })).toBeNull();
  });
  it('maps getUserMedia errors', () => {
    expect(cameraErrorProblem({ name: 'NotAllowedError' })).toBe('denied');
    expect(cameraErrorProblem({ name: 'NotFoundError' })).toBe('no_camera');
    expect(cameraErrorProblem(new Error('x'))).toBe('failed');
  });
  it('fits frames within 1024 px', () => {
    expect(fitWithin(1920, 1080)).toEqual({ w: 1024, h: 576 });
    expect(fitWithin(640, 480)).toEqual({ w: 640, h: 480 });
  });
});

describe('scan-fix: camera constraints and typed barcodes', () => {
  it('asks for 1080p with a 720p minimum, and retries without the minimum', () => {
    expect(videoConstraints(true)).toMatchObject({ width: { ideal: 1920, min: 1280 }, height: { ideal: 1080, min: 720 }, facingMode: { ideal: 'environment' } });
    expect(videoConstraints(false).width).toEqual({ ideal: 1920 });
  });
  it('continuous focus and the torch only when the track offers them', () => {
    expect(focusConstraints({ focusMode: ['manual', 'continuous'] })).toEqual({ advanced: [{ focusMode: 'continuous' }] });
    expect(focusConstraints({ focusMode: ['manual'] })).toBeNull();
    expect(focusConstraints(null)).toBeNull();
    expect(supportsTorch({ torch: true })).toBe(true);
    expect(supportsTorch({})).toBe(false);
    expect(torchConstraints(true)).toEqual({ advanced: [{ torch: true }] });
  });
  it('typedGtin validates the check digit and canonicalises (spaces / dashes allowed)', () => {
    const n = (d: string) => normalizeGtin(d);
    expect(typedGtin('2001234567893', n)).toBe('2001234567893');
    expect(typedGtin(' 2001 2345-67893 ', n)).toBe('2001234567893');
    expect(typedGtin('2001234567894', n)).toBeNull();
    expect(typedGtin('12345', n)).toBeNull();
    expect(typedGtin('abc', n)).toBeNull();
    expect(typedGtin('036000291452', n)).toBe('0036000291452'); // UPC-A -> 13 digits
  });
});

describe('live fix 7: the sheet without a camera picture', () => {
  const at = (o: Partial<Parameters<typeof cameraStatus>[0]>) => cameraStatus({ problem: null, live: false, waited: false, scanning: true, ...o });
  it('an unanswered permission prompt: after 4 s, allow the camera or type the barcode', () => {
    expect(CAMERA_WAIT_MS).toBe(4000);
    expect(at({})).toBe('scan.starting');
    expect(at({ waited: true })).toBe('scan.allowOrType');
    expect(at({ waited: true, live: true })).toBeNull();
  });
  it('a denied permission says the same at once; other problems keep their own line', () => {
    expect(at({ problem: 'denied' })).toBe('scan.allowOrType');
    expect(at({ problem: 'no_camera', waited: true })).toBe('scan.noCamera');
    expect(at({ problem: 'denied', scanning: false })).toBe('scan.denied');
  });
});
