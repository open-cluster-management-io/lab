import { useParams } from 'react-router-dom';

export interface DetailCoordinates {
  name?: string;
  namespace?: string;
  cluster?: string;
}

/** Routes identify resources in the URL. Map drawers supply the selected node's coordinates. */
export function useDetailCoordinates(selected: DetailCoordinates) {
  const { name, namespace } = useParams<DetailCoordinates>();
  // On a route Headlamp resolves the first connection in a group. The raw :cluster
  // parameter can be "hub+east+west" and is not a Kubernetes API connection.
  return { name, namespace, ...selected };
}
