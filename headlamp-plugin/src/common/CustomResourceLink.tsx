import { Router } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import type { ReactNode } from 'react';

export default function CustomResourceLink({
  cluster,
  crd,
  name,
  namespace,
  children,
}: {
  cluster: string;
  crd: string;
  name: string;
  namespace?: string;
  children: ReactNode;
}) {
  const params = { cluster, crd, crName: name, namespace: namespace || '-' };
  // The drawer uses activeCluster, while the full CRD page reads :cluster as one connection.
  return (
    <Link
      routeName="customresource"
      activeCluster={cluster}
      params={params}
      to={Router.createRouteURL('customresource', params)}
    >
      {children}
    </Link>
  );
}

export function crdName(resource: { apiName: string; apiGroupName: string }) {
  return resource.apiName + '.' + resource.apiGroupName;
}

/** Links an object to its custom-resource page on its own connection. */
export function objectLink(item: KubeObject, children: ReactNode = item.metadata.name) {
  return (
    <CustomResourceLink
      key={item.metadata.uid}
      cluster={item.cluster}
      crd={crdName(item._class())}
      namespace={item.metadata.namespace}
      name={item.metadata.name}
    >
      {children}
    </CustomResourceLink>
  );
}

/** An objectLink that shows the namespace too, for tables without a Namespace column. */
export function namespacedObjectLink(item: KubeObject) {
  return objectLink(item, item.metadata.namespace + '/' + item.metadata.name);
}

/** A Name column that opens the resource's custom-resource page on its own connection. */
export function customResourceNameColumn<T extends KubeObject>(
  label: string,
  resource: { apiName: string; apiGroupName: string; new (...args: any[]): T }
) {
  return {
    id: 'name',
    label,
    getValue: (item: T) => item.metadata.name,
    render: (item: T) => (
      <CustomResourceLink
        cluster={item.cluster}
        crd={crdName(resource)}
        name={item.metadata.name}
        namespace={item.metadata.namespace}
      >
        {item.metadata.name}
      </CustomResourceLink>
    ),
  };
}
