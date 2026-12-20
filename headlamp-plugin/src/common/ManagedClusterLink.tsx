import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';

/** Links to a ManagedCluster detail page on the connection that served the referring object. */
export default function ManagedClusterLink({ hub, name }: { hub: string; name: string }) {
  return (
    <Link routeName="ocm-cluster-detail" params={{ cluster: hub, name }}>
      {name}
    </Link>
  );
}
