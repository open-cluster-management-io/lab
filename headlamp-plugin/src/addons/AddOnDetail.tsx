import {
  ConditionsTable,
  Link,
  MainInfoSection,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { useParams } from 'react-router-dom';
import StatusLabel, { conditionToStatus } from '../common/StatusLabel';
import { getConditionStatus } from '../helpers';
import { ClusterManagementAddOn, ManagedClusterAddOn } from '../resources';

export default function AddOnDetail() {
  const { name } = useParams<{ name: string }>();
  const [addon, error] = ClusterManagementAddOn.useGet(name!);
  const [clusterAddons] = ManagedClusterAddOn.useList();

  if (error) {
    return (
      <SectionBox title="Add-on">
        <p>Error loading add-on: {error.toString()}</p>
      </SectionBox>
    );
  }

  if (!addon) {
    return (
      <SectionBox title="Add-on">
        <p>Loading...</p>
      </SectionBox>
    );
  }

  const perCluster =
    clusterAddons?.filter(
      (ca: InstanceType<typeof ManagedClusterAddOn>) => ca.metadata.name === name
    ) ?? [];

  return (
    <>
      <MainInfoSection
        resource={addon}
        title="Add-on"
        extraInfo={[
          {
            name: 'Display Name',
            value: addon.displayName,
          },
          {
            name: 'Description',
            value: addon.description || '-',
          },
          {
            name: 'Install Strategy',
            value: addon.installStrategy,
          },
          {
            name: 'Clusters',
            value: perCluster.length.toString(),
          },
        ]}
      />

      <SectionBox title="Cluster Status">
        {perCluster.length > 0 ? (
          <SimpleTable
            data={perCluster}
            columns={[
              {
                label: 'Cluster',
                getter: (ca: InstanceType<typeof ManagedClusterAddOn>) => (
                  <Link routeName="ocm-cluster-detail" params={{ name: ca.metadata.namespace }}>
                    {ca.metadata.namespace}
                  </Link>
                ),
                sort: true,
              },
              {
                label: 'Available',
                getter: (ca: InstanceType<typeof ManagedClusterAddOn>) => {
                  const available = getConditionStatus(ca.jsonData.status?.conditions, 'Available');
                  return (
                    <StatusLabel status={conditionToStatus(available?.status)}>
                      {available?.status === 'True'
                        ? 'Available'
                        : available?.status === 'False'
                        ? 'Unavailable'
                        : 'Unknown'}
                    </StatusLabel>
                  );
                },
              },
              {
                label: 'Configured',
                getter: (ca: InstanceType<typeof ManagedClusterAddOn>) => {
                  const configured = getConditionStatus(
                    ca.jsonData.status?.conditions,
                    'Configured'
                  );
                  return (
                    <StatusLabel status={conditionToStatus(configured?.status)}>
                      {configured?.status === 'True'
                        ? 'Yes'
                        : configured?.status === 'False'
                        ? 'No'
                        : 'Unknown'}
                    </StatusLabel>
                  );
                },
              },
              {
                label: 'Install Namespace',
                getter: (ca: InstanceType<typeof ManagedClusterAddOn>) => ca.installNamespace,
              },
            ]}
          />
        ) : (
          <p>Not installed on any clusters.</p>
        )}
      </SectionBox>

      <SectionBox title="Conditions">
        {perCluster.map((ca: InstanceType<typeof ManagedClusterAddOn>) => (
          <div key={ca.metadata.namespace}>
            <h4>{ca.metadata.namespace}</h4>
            <ConditionsTable resource={ca} />
          </div>
        ))}
      </SectionBox>
    </>
  );
}
