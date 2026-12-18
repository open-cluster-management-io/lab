import { useOCMPageClusters } from '../helpers';
import { ManagedCluster } from '../resources';
import { ClusterTable } from './ClusterTable';

export default function ClusterList() {
  const selected = useOCMPageClusters();
  const clusters = ManagedCluster.useList({ clusters: selected });
  return <ClusterTable clusters={clusters} />;
}
