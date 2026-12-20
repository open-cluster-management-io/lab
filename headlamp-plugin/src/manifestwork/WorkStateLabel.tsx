import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import StatusLabel from '../common/StatusLabel';
import { workSeverity, workState } from './status';

export function WorkStateLabel({ state }: { state: ReturnType<typeof workState> }) {
  const { t } = useTranslation();
  return <StatusLabel status={workSeverity(state)}>{t(state)}</StatusLabel>;
}
