import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { StatusLabel as HeadlampStatusLabel } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import type { ReactNode } from 'react';
import { getConditionStatus } from '../helpers';
import { conditionToStatus } from './conditionStatus';

export { conditionToStatus } from './conditionStatus';

export default function StatusLabel({
  status,
  children,
}: {
  status: ReturnType<typeof conditionToStatus>;
  children: ReactNode;
}) {
  return (
    <HeadlampStatusLabel status={status === 'unknown' ? '' : status}>
      {children}
    </HeadlampStatusLabel>
  );
}

function conditionText(
  status: string | null | undefined,
  whenTrue: string,
  whenFalse: string,
  unknown: string
) {
  return status === 'True' ? whenTrue : status === 'False' ? whenFalse : unknown;
}

export function ConditionStatusLabel({
  status,
  whenTrue,
  whenFalse,
}: {
  status?: string | null;
  whenTrue?: string;
  whenFalse?: string;
}) {
  const { t } = useTranslation();
  return (
    <StatusLabel status={conditionToStatus(status)}>
      {conditionText(status, whenTrue ?? t('Yes'), whenFalse ?? t('No'), t('Unknown'))}
    </StatusLabel>
  );
}

/** Filter and sort by the same localized text shown in the badge. */
export function useConditionColumn(
  find: (item: KubeObject, type: string) => { status: string } | null | undefined = (item, type) =>
    getConditionStatus(item.jsonData.status?.conditions, type)
) {
  const { t } = useTranslation();
  return (label: string, type: string, whenTrue = t('Yes'), whenFalse = t('No')) => {
    const status = (item: KubeObject) => find(item, type)?.status;
    return {
      label,
      getValue: (item: KubeObject) =>
        conditionText(status(item), whenTrue, whenFalse, t('Unknown')),
      render: (item: KubeObject) => (
        <ConditionStatusLabel status={status(item)} whenTrue={whenTrue} whenFalse={whenFalse} />
      ),
    };
  };
}
