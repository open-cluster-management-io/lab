import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import type { ReactNode } from 'react';
import { useHeadlampClustersForSpoke } from './headlampClustersForSpoke';

/** Repeats the content for each Headlamp connection verified to reach a member cluster. */
export function SpokeConnections({
  hub,
  member,
  children,
}: {
  hub: string;
  member: string;
  children: (connection: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const connections = useHeadlampClustersForSpoke(hub, member);
  return (
    <>
      {!connections.length && t('No verified spoke connection.')}
      {connections.map(c => (
        <div key={c.name}>
          {c.name}
          {children(c.name)}
        </div>
      ))}
    </>
  );
}
