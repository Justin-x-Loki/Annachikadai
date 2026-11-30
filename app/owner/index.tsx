import { Redirect } from 'expo-router';

// The root role guard lands owners on `/owner`; the Counter is the home tab.
export default function OwnerIndex() {
  return <Redirect href="/owner/counter" />;
}
