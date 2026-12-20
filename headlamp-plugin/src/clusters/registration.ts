import { CertificationRequest } from '@peculiar/asn1-csr';
import { AsnParser } from '@peculiar/asn1-schema';
import { HubRequest, readResource } from '../common/writes';
import type { ManagedCluster } from '../resources';
import { clusterLabel } from './clusterProfile';

export function deniedByHub(cluster: ManagedCluster) {
  return (
    !cluster.jsonData.spec?.hubAcceptsClient &&
    cluster.jsonData.status?.conditions?.find(
      (c: { type: string; status: string; reason?: string }) =>
        (c.type === 'HubAcceptedManagedCluster' &&
          c.status === 'False' &&
          c.reason === 'HubClusterAdminDenied') ||
        (c.type === 'HubDeniedManagedCluster' && c.status === 'True')
    )
  );
}

const csrPath = '/apis/certificates.k8s.io/v1/certificatesigningrequests';
const subjectPrefix = 'system:open-cluster-management:';
const clientUsages = ['client auth', 'digital signature', 'key encipherment'];
const pemHeader = '-----BEGIN CERTIFICATE REQUEST-----';
const pemFooter = '-----END CERTIFICATE REQUEST-----';

interface RegistrationCSR {
  metadata: {
    name: string;
    generateName?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    uid: string;
    resourceVersion: string;
    deletionTimestamp?: string;
    creationTimestamp?: string;
  };
  spec: {
    username: string;
    groups: string[];
    signerName: string;
    usages: string[];
    request: string;
  };
  status?: { certificate?: string; conditions?: { type: string }[] };
}

function bootstrapRequester({ metadata, spec }: RegistrationCSR) {
  const { username, groups, signerName } = spec;
  const grpc = signerName === 'open-cluster-management.io/grpc';
  if (grpc) {
    if (
      username !== 'system:serviceaccount:open-cluster-management-hub:grpc-server-sa' ||
      !groups?.includes('system:serviceaccounts:open-cluster-management-hub')
    )
      return;
  } else if (signerName !== 'kubernetes.io/kube-apiserver-client') return;

  // Only the OCM gRPC server records the authenticated caller on behalf of the agent.
  const requester = grpc ? metadata.annotations?.['open-cluster-management.io/csr-user'] : username;
  if (!requester) return;
  if (
    /^system:bootstrap:[a-z0-9]{6}$/.test(requester) &&
    (grpc || groups?.includes('system:bootstrappers:managedcluster'))
  )
    return requester;
  if (
    /^system:serviceaccount:open-cluster-management:agent-registration-bootstrap(?:-[a-z0-9.-]+)?$/.test(
      requester
    ) &&
    (grpc || groups?.includes('system:serviceaccounts:open-cluster-management'))
  )
    return requester;
}

/** A cluster-name label is only a hint. Check the identity the certificate would grant. */
export function registrationIdentity(csr: RegistrationCSR, clusterName: string) {
  const { metadata, spec, status } = csr;
  const requester = bootstrapRequester(csr);
  if (
    !metadata.uid ||
    !metadata.resourceVersion ||
    metadata.deletionTimestamp ||
    metadata.labels?.[clusterLabel] !== clusterName ||
    metadata.labels['open-cluster-management.io/addon-name'] !== undefined ||
    // Kubernetes may truncate the prefix in name on long cluster names.
    (metadata.generateName !== clusterName + '-' && !metadata.name.startsWith(clusterName + '-')) ||
    !requester ||
    !spec.usages?.includes('client auth') ||
    spec.usages.some(usage => !clientUsages.includes(usage)) ||
    status?.certificate ||
    status?.conditions?.some(c => ['Approved', 'Denied', 'Failed'].includes(c.type))
  )
    return;
  try {
    const pem = atob(spec.request).trim();
    if (!pem.startsWith(pemHeader) || !pem.endsWith(pemFooter)) return;
    const body = pem.slice(pemHeader.length, pem.length - pemFooter.length);
    if (!/^\s[a-zA-Z0-9+/=\s]+$/.test(body)) return;
    const der = Uint8Array.from(atob(body.trimStart()), c => c.charCodeAt(0));
    const { subject } = AsnParser.parse(der, CertificationRequest).certificationRequestInfo;
    const attributes = Array.from(subject).flatMap(rdn => Array.from(rdn));
    const names = attributes.filter(a => a.type === '2.5.4.3');
    const groups = attributes.filter(a => a.type === '2.5.4.10').map(a => a.value.toString());
    const expected = subjectPrefix + clusterName;
    if (
      names.length !== 1 ||
      !groups.includes(expected) ||
      groups.some(group => group !== expected && group !== subjectPrefix + 'managed-clusters')
    )
      return;
    const commonName = names[0].value.toString();
    const agent = commonName.slice(expected.length + 1);
    if (commonName.startsWith(expected + ':') && agent && !agent.includes(':')) {
      return { subject: commonName, requester };
    }
  } catch {
    return;
  }
}

export interface PendingRegistration {
  csr: RegistrationCSR;
  subject: string;
  requester: string;
}

export async function pendingRegistrations(
  cluster: ManagedCluster
): Promise<PendingRegistration[]> {
  const selector = encodeURIComponent(clusterLabel + '=' + cluster.metadata.name);
  const result: { items: RegistrationCSR[] } = await readResource(
    cluster.cluster,
    csrPath + '?labelSelector=' + selector
  );
  return result.items.flatMap(csr => {
    const identity = registrationIdentity(csr, cluster.metadata.name);
    return identity ? [{ csr, ...identity }] : [];
  });
}

export function approvalRequest(cluster: ManagedCluster, csr: RegistrationCSR): HubRequest {
  if (!registrationIdentity(csr, cluster.metadata.name))
    throw new Error('Invalid registration request');
  const condition = {
    type: 'Approved',
    status: 'True',
    reason: 'OCMRegistrationApproved',
    message: 'Approved for managed cluster registration',
    lastUpdateTime: new Date().toISOString(),
  };
  return {
    hub: cluster.cluster,
    path: csrPath + '/' + encodeURIComponent(csr.metadata.name) + '/approval',
    method: 'PUT',
    body: {
      ...csr,
      status: { ...csr.status, conditions: [...(csr.status?.conditions ?? []), condition] },
    },
  };
}
