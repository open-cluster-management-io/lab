import { SectionBox } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { ReactNode } from 'react';
import { useOCMPageConnections } from '../helpers';

/** One titled section for each connection that the page reads. */
export default function ConnectionSections({
  title,
  children,
}: {
  title: string;
  children: (hub: string) => ReactNode;
}) {
  const { clusters, label } = useOCMPageConnections();
  return (
    <>
      {clusters.map(hub => (
        <SectionBox key={hub} title={title + ' · ' + label(hub)}>
          {children(hub)}
        </SectionBox>
      ))}
    </>
  );
}
