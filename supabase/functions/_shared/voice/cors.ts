// CORS policy for the `voice` function: any localhost / 127.0.0.1 port, plus an optional extra list.
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

export function parseExtraOrigins(raw: string | undefined | null): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function isAllowedOrigin(origin: string | null | undefined, extra: readonly string[] = []): boolean {
  if (!origin) return false;
  return LOCAL_ORIGIN.test(origin) || extra.includes(origin);
}

/** Reflects an allowed origin; adds no Allow-Origin header otherwise (non-browser callers do not need it). */
export function corsHeaders(origin: string | null | undefined, extra: readonly string[] = []): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (isAllowedOrigin(origin, extra)) headers['Access-Control-Allow-Origin'] = origin as string;
  return headers;
}
