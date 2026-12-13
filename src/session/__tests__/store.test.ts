// Sign-out must end this device's session only: mentors share one demo owner account per shop.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const signOut = vi.hoisted(() => vi.fn());

vi.mock('../../lib/supabase.ts', () => ({
  isSupabaseConfigured: true,
  supabase: { auth: { signOut } },
  SUPABASE_NOT_CONFIGURED_MESSAGE: 'not configured',
}));

const { useSession } = await import('../store.ts');

beforeEach(() => {
  signOut.mockReset();
  signOut.mockResolvedValue({ error: null });
});

describe('session store', () => {
  it('signs out this device only, not every device on the account', async () => {
    useSession.setState({ status: 'ready', user: { id: 'u1' } as never });
    await useSession.getState().signOut();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(useSession.getState()).toMatchObject({ status: 'signed_out', user: null, shop: null });
  });
});
