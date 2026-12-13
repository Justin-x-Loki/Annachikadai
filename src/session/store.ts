import type { Session, User } from '@supabase/supabase-js';
import { create } from 'zustand';

import type { Distributor, Profile } from '@shared/contracts/types.ts';

import { getMyProfile, getShop, type OwnerShop } from '../lib/db.ts';
import { getDistributor } from '../lib/supplyDb.ts';
import { clearBillScope, setBillScope } from '../owner/billStore.ts';
import {
  isSupabaseConfigured,
  supabase,
  SUPABASE_NOT_CONFIGURED_MESSAGE,
} from '../lib/supabase.ts';
import { DEMO_SHOPS } from '../../supabase/seed/shops.ts';

export type SessionStatus = 'loading' | 'signed_out' | 'ready' | 'error';

export interface SessionState {
  status: SessionStatus;
  user: User | null;
  profile: Profile | null;
  /** Owners only. */
  shop: OwnerShop | null;
  /** Distributors only (0023). */
  distributor: Distributor | null;
  error: string | null;
  init: () => void;
  signInAsOwner: (shopIndex: number) => Promise<void>;
  signInAsCustomer: () => Promise<void>;
  signInAsDistributor: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Replaces the owner's shop after a settings change (same shop id only). */
  setShop: (shop: OwnerShop) => void;
}

const OWNER_PREFIX = process.env.EXPO_PUBLIC_DEMO_OWNER_EMAIL_PREFIX;
const OWNER_PASSWORD = process.env.EXPO_PUBLIC_DEMO_OWNER_PASSWORD;

let initialised = false;
let loadSeq = 0;

export const useSession = create<SessionState>((set, get) => {
  /** Loads profile (+ shop for owners) for a session; ignores stale results. */
  async function load(session: Session | null) {
    const seq = ++loadSeq;
    if (!session) {
      setBillScope(null, null);
      set({ status: 'signed_out', user: null, profile: null, shop: null, distributor: null, error: null });
      return;
    }
    // Keep 'loading' only for the first load; later token refreshes keep the UI steady.
    if (get().user?.id !== session.user.id) {
      set({ status: 'loading', user: session.user, profile: null, shop: null, distributor: null, error: null });
    }
    try {
      const profile = await getMyProfile();
      if (seq !== loadSeq) return;
      if (!profile) throw new Error('No profile found for this account');
      let shop: OwnerShop | null = null;
      if (profile.role === 'owner') {
        if (!profile.shop_id) throw new Error('Owner account has no shop');
        shop = await getShop(profile.shop_id);
        if (seq !== loadSeq) return;
        if (!shop) throw new Error('Shop not found');
      }
      let distributor: Distributor | null = null;
      if (profile.role === 'distributor') {
        if (!profile.distributor_id) throw new Error('Distributor account has no distributor');
        distributor = await getDistributor(profile.distributor_id);
        if (seq !== loadSeq) return;
        if (!distributor) throw new Error('Distributor not found');
      }
      // Open bills are stored per shop and user; customers get no bill scope.
      setBillScope(shop?.id ?? null, shop ? session.user.id : null);
      set({ status: 'ready', user: session.user, profile, shop, distributor, error: null });
    } catch (e) {
      if (seq !== loadSeq) return;
      set({
        status: 'error',
        user: session.user,
        profile: null,
        shop: null,
        distributor: null,
        error: e instanceof Error ? e.message : 'Could not load your account',
      });
    }
  }

  return {
    status: 'loading',
    user: null,
    profile: null,
    shop: null,
    distributor: null,
    error: null,

    init() {
      if (initialised) return;
      initialised = true;
      if (!isSupabaseConfigured) {
        // No backend configured: show the login screen (with its "key not set" banner).
        set({ status: 'signed_out' });
        return;
      }
      supabase.auth.onAuthStateChange((event, session) => {
        // Never await supabase calls inside this callback (it can deadlock auth); defer.
        if (event === 'TOKEN_REFRESHED' && get().status === 'ready') return;
        setTimeout(() => void load(session), 0);
      });
      void supabase.auth.getSession().then(({ data }) => {
        // onAuthStateChange(INITIAL_SESSION) also fires; load() is idempotent via loadSeq.
        void load(data.session);
      });
    },

    async signInAsOwner(shopIndex) {
      if (!isSupabaseConfigured) throw new Error(SUPABASE_NOT_CONFIGURED_MESSAGE);
      const shop = DEMO_SHOPS[shopIndex];
      if (!shop || !OWNER_PREFIX || !OWNER_PASSWORD) {
        throw new Error('Owner demo login is not set up');
      }
      const email = `${OWNER_PREFIX}-${shopIndex + 1}@annachikadai.test`.toLowerCase();
      const { error } = await supabase.auth.signInWithPassword({ email, password: OWNER_PASSWORD });
      if (error) throw new Error('Could not sign in as owner. Please try again.');
    },

    async signInAsDistributor() {
      if (!isSupabaseConfigured) throw new Error(SUPABASE_NOT_CONFIGURED_MESSAGE);
      if (!OWNER_PREFIX || !OWNER_PASSWORD) throw new Error('Distributor demo login is not set up');
      // Same demo password as the owners (scripts/seed.ts seedDistributor).
      const email = `${OWNER_PREFIX}-distributor@annachikadai.test`.toLowerCase();
      const { error } = await supabase.auth.signInWithPassword({ email, password: OWNER_PASSWORD });
      if (error) throw new Error('Could not sign in as distributor. Please try again.');
    },

    async signInAsCustomer() {
      if (!isSupabaseConfigured) throw new Error(SUPABASE_NOT_CONFIGURED_MESSAGE);
      // Reuse an existing anonymous session instead of creating a new user each visit.
      const { data } = await supabase.auth.getSession();
      if (data.session?.user.is_anonymous) {
        await load(data.session);
        return;
      }
      const { error } = await supabase.auth.signInAnonymously();
      if (error) throw new Error('Could not start as customer. Please try again.');
    },

    setShop(shop) {
      if (get().shop?.id === shop.id) set({ shop });
    },

    async signOut() {
      clearBillScope();
      // This device only: the default scope ('global') also revokes every other device signed in to
      // the same demo owner account.
      if (isSupabaseConfigured) await supabase.auth.signOut({ scope: 'local' });
      await load(null);
    },
  };
});
