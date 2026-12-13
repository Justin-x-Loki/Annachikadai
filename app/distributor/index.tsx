import { Redirect } from 'expo-router';

// The root role guard lands distributors on `/distributor`; the order inbox is the home tab.
export default function DistributorIndex() {
  return <Redirect href="/distributor/orders" />;
}
