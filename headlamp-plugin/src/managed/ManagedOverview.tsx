import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  NameValueTable,
  ResourceTable,
  SectionBox,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { Stack, Typography } from '@mui/material';
import { customResourceNameColumn } from '../common/CustomResourceLink';
import { useResourceRows } from '../common/OCMResourceList';
import { ResourceListState } from '../common/ResourceState';
import { ConditionStatusLabel } from '../common/StatusLabel';
import { getConditionStatus, useOCMPageConnections } from '../helpers';
import { AppliedManifestWork, ClusterClaim, Klusterlet } from '../resources';
import AgentPods from './AgentPods';

function KlusterletInfo({ klusterlet }: { klusterlet: Klusterlet }) {
  const { t } = useTranslation();
  const { label } = useOCMPageConnections();
  const available = getConditionStatus(klusterlet.jsonData.status?.conditions, 'Available');
  return (
    <div>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, mb: 1 }}>
        {label(klusterlet.cluster)} / {klusterlet.metadata.name}
      </Typography>
      <NameValueTable
        rows={[
          { name: t('Cluster Name'), value: klusterlet.clusterName || '-' },
          { name: t('Deploy Mode'), value: klusterlet.deployMode },
          { name: t('Agent Namespace'), value: klusterlet.agentNamespace },
          {
            name: t('Status'),
            value: (
              <ConditionStatusLabel
                status={available?.status}
                whenTrue={t('Available')}
                whenFalse={t('Unavailable')}
              />
            ),
          },
        ]}
      />
      <ConditionsTable resource={klusterlet.jsonData} />
    </div>
  );
}

export default function ManagedOverview() {
  const { t } = useTranslation();
  const selected = K8s.useSelectedClusters();
  const { clusters: pageClusters, clusterColumn } = useOCMPageConnections();
  const clusters = pageClusters ?? selected;
  const klusterlets = Klusterlet.useList({ clusters });
  const claims = ClusterClaim.useList({ clusters });
  const appliedWorks = AppliedManifestWork.useList({ clusters });
  const claimRows = useResourceRows(claims.items);
  const workRows = useResourceRows(appliedWorks.items);

  return (
    <>
      <SectionBox title={t('Klusterlets')}>
        <ResourceListState
          result={klusterlets}
          resource={t('klusterlets')}
          empty={t('No klusterlets found.')}
        >
          {items => (
            <Stack spacing={3}>
              {items.map(klusterlet => (
                <KlusterletInfo
                  key={JSON.stringify([klusterlet.cluster, klusterlet.metadata.name])}
                  klusterlet={klusterlet}
                />
              ))}
            </Stack>
          )}
        </ResourceListState>
      </SectionBox>

      <SectionBox title={t('Cluster Claims')}>
        <ResourceListState
          result={{ ...claims, items: claimRows }}
          resource={t('cluster claims')}
          empty={t('No cluster claims found.')}
        >
          {items => (
            <ResourceTable.default<typeof ClusterClaim>
              id="ocm-clusterclaims"
              reflectInURL="ocm-clusterclaims"
              data={items}
              columns={[
                customResourceNameColumn(t('Name'), ClusterClaim),
                clusterColumn,
                {
                  label: t('Value'),
                  getValue: (claim: InstanceType<typeof ClusterClaim>) => claim.claimValue || '-',
                },
              ]}
            />
          )}
        </ResourceListState>
      </SectionBox>

      <SectionBox title={t('Applied ManifestWorks')}>
        <ResourceListState
          result={{ ...appliedWorks, items: workRows }}
          resource={t('applied manifest works')}
          empty={t('No manifest works applied to this cluster.')}
        >
          {items => (
            <ResourceTable.default<typeof AppliedManifestWork>
              id="ocm-appliedmanifestworks"
              reflectInURL="ocm-appliedmanifestworks"
              data={items}
              columns={[
                customResourceNameColumn(t('Name'), AppliedManifestWork),
                clusterColumn,
                {
                  label: t('Resources'),
                  getValue: (work: InstanceType<typeof AppliedManifestWork>) =>
                    work.appliedResources.length.toString(),
                },
                'age',
              ]}
            />
          )}
        </ResourceListState>
      </SectionBox>

      <AgentPods clusters={clusters} />
    </>
  );
}
