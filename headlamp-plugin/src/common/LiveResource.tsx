import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { ObjectRef, ResourceType, servesGroup } from '../map/resources';
import CustomResourceLink from './CustomResourceLink';

export function LiveResource({
  cluster,
  address,
  types = [],
}: {
  cluster: string;
  address: ObjectRef;
  types?: ResourceType[];
}) {
  const { group, resource, kind, namespace, name } = address;
  const match = Object.values(K8s.ResourceClasses).find(
    c => (resource ? c.apiName === resource : c.kind === kind) && servesGroup(c, group)
  );
  const path = [kind || resource, namespace, name].filter(Boolean).join('/');
  if (!name) return <>{path}</>;
  if (match?.detailsRoute && (!match.isNamespaced || namespace))
    return (
      <Link
        routeName={match.detailsRoute}
        activeCluster={cluster}
        params={{ cluster, name, namespace }}
      >
        {path}
      </Link>
    );
  const plural = resource || types.find(t => t.group === group && t.kind === kind)?.resource;
  return group && plural ? (
    <CustomResourceLink
      cluster={cluster}
      crd={plural + '.' + group}
      namespace={namespace}
      name={name}
    >
      {path}
    </CustomResourceLink>
  ) : (
    <>{path}</>
  );
}
