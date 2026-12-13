// Give-up timer for RPCs the owner's talk loop awaits. supabase-js has no timeout, so on a stalled
// network an await would keep the talk button busy forever. On timeout the caller gets an Error
// with a message fit to show and speak; a late answer is ignored.
export const RPC_TIMEOUT_MS = 15_000;
export const SLOW_NETWORK_MESSAGE = 'Network is slow, say it again';

export class RpcTimeout extends Error {}

export function withTimeout<T>(p: Promise<T>, message: string = SLOW_NETWORK_MESSAGE, ms: number = RPC_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new RpcTimeout(message)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
