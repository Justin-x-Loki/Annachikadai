import { describe, expect, it } from 'vitest';

import { cameraErrorProblem, cameraProblem, fitWithin } from '../cameraTypes.ts';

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
