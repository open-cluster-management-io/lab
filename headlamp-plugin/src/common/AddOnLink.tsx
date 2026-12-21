import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';

/** Links to a ClusterManagementAddOn detail page on the connection that served the referring object. */
export default function AddOnLink({ hub, name }: { hub: string; name: string }) {
  return (
    <Link routeName="ocm-addon-detail" params={{ cluster: hub, name }}>
      {name}
    </Link>
  );
}
