import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Box } from '@mui/material';
import { permissionOwner } from '../clusters/permissions';
import StatusLabel from '../common/StatusLabel';
import {
  replicaSetLabel,
  replicaSetOf,
  replicaSetOwnerAnnotation,
} from '../manifestworkreplicaset/owner';
import { appsGroup } from '../map/resources';
import { ClusterPermission, ManifestWork } from '../resources';

export function workController(work: ManifestWork) {
  const annotations = work.metadata.annotations;
  if (
    work.metadata.labels?.['work.open-cluster-management.io/ownerkey-hash'] !== undefined ||
    work.metadata.labels?.[replicaSetLabel] !== undefined ||
    annotations?.[replicaSetOwnerAnnotation] !== undefined
  )
    return 'ManifestWorkReplicaSet';
  const appSet = annotations?.[appsGroup + '/hosting-applicationset'];
  if (appSet) return 'ApplicationSet/' + appSet;
  const app = annotations?.[appsGroup + '/hub-application-name'];
  const namespace = annotations?.[appsGroup + '/hub-application-namespace'];
  if (app && namespace) return 'Application/' + namespace + '/' + app;
  const subscription = annotations?.[appsGroup + '/hosting-subscription'];
  if (subscription) return 'Subscription/' + subscription;
  const addon = work.metadata.labels?.['open-cluster-management.io/addon-name'];
  if (addon !== undefined) return 'ManagedClusterAddOn/' + addon;
  const owner = work.metadata.ownerReferences?.find(ref => ref.controller);
  return owner && owner.kind + '/' + owner.name;
}

function PermissionSource({
  work,
  owner,
}: {
  work: ManifestWork;
  owner: NonNullable<ReturnType<typeof permissionOwner>>;
}) {
  const [item, error] = ClusterPermission.useGet(owner.name, work.metadata.namespace, {
    cluster: work.cluster,
  });
  const title = owner.kind + '/' + owner.name;
  if (
    error ||
    !item ||
    item.cluster !== work.cluster ||
    item.metadata.uid !== owner.uid ||
    item.metadata.namespace !== work.metadata.namespace
  )
    return <StatusLabel status="unknown">{title}</StatusLabel>;
  return <Link kubeObject={item}>{title}</Link>;
}

export default function WorkSource({ work, detail }: { work: ManifestWork; detail?: boolean }) {
  const { t } = useTranslation();
  const replicaSet = replicaSetOf(work);
  const owner = detail && permissionOwner(work);
  if (owner) return <PermissionSource work={work} owner={owner} />;
  if (!replicaSet)
    return <StatusLabel status="unknown">{workController(work) ?? t('Manual')}</StatusLabel>;

  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
      <StatusLabel status="success">ReplicaSet</StatusLabel>
      <Link
        routeName="ocm-manifestworkreplicaset-detail"
        params={{ ...replicaSet, cluster: work.cluster }}
      >
        {replicaSet.namespace}/{replicaSet.name}
      </Link>
    </Box>
  );
}
