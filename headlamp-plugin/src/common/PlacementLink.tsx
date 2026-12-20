import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { ReactNode } from 'react';

/** Links to a Placement detail page on the connection that served the referring object. */
export default function PlacementLink({
  hub,
  namespace,
  name,
  children = name,
}: {
  hub: string;
  namespace: string;
  name: string;
  children?: ReactNode;
}) {
  return (
    <Link routeName="ocm-placement-detail" params={{ cluster: hub, namespace, name }}>
      {children}
    </Link>
  );
}
