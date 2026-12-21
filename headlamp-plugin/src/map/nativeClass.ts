import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { MapResource, servesGroup } from './resources';

/** A third-party kind may share its name with a built-in Kubernetes kind. */
export function nativeClass(item: MapResource) {
  const cls = K8s.ResourceClasses[item.type.kind as keyof typeof K8s.ResourceClasses];
  return cls && cls.kind === item.type.kind && servesGroup(cls, item.type.group) ? cls : undefined;
}
