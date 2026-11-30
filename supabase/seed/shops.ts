import type { SeedShop } from './types.ts';

// Fixed ids so upserts are idempotent and other code / tests can refer to the demo shops.
export const DEMO_SHOP_IDS = [
  '5e1a0001-0000-4000-8000-000000000001', // Mylapore
  '5e1a0002-0000-4000-8000-000000000002', // T. Nagar
  '5e1a0003-0000-4000-8000-000000000003', // Velachery
] as const;

export const DEMO_SHOPS: SeedShop[] = [
  {
    id: DEMO_SHOP_IDS[0],
    name: 'Annachi Provisions',
    area: 'Mylapore',
    upi_vpa: 'demo.mylapore@okaxis',
    languages: ['ta', 'en'],
    is_test: false,
  },
  {
    id: DEMO_SHOP_IDS[1],
    name: 'Sri Murugan Stores',
    area: 'T. Nagar',
    upi_vpa: 'demo.tnagar@oksbi',
    languages: ['ta', 'hi', 'en'],
    is_test: false,
  },
  {
    id: DEMO_SHOP_IDS[2],
    name: 'Lakshmi Mart',
    area: 'Velachery',
    upi_vpa: 'demo.velachery@okhdfcbank',
    languages: ['ta', 'en'],
    is_test: false,
  },
];
