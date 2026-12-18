import { Icon } from '@iconify/react';
import { Router, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Button, ListItemText, ListSubheader, Menu, MenuItem } from '@mui/material';
import { useState } from 'react';
import { useHistory } from 'react-router-dom';
import { useHeadlampClustersForSpoke } from './headlampClustersForSpoke';

/**
 * Opens a spoke from its OCM ClusterProfile. If Headlamp registered it through
 * multiple namespaces or access providers, the button opens a menu.
 */
export default function GoToCluster({ hub, spokeName }: { hub: string; spokeName: string }) {
  const { t } = useTranslation();
  const headlampClusters = useHeadlampClustersForSpoke(hub, spokeName);
  const history = useHistory();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);

  if (headlampClusters.length === 0) return null;

  const several = headlampClusters.length > 1;
  const open = (name: string) => history.push(Router.createRouteURL('cluster', { cluster: name }));

  return (
    <>
      <Button
        variant="outlined"
        size="small"
        startIcon={<Icon icon="mdi:open-in-app" />}
        endIcon={several ? <Icon icon="mdi:menu-down" /> : undefined}
        aria-haspopup={several ? 'menu' : undefined}
        aria-expanded={several ? !!menuAnchor : undefined}
        onClick={event =>
          several ? setMenuAnchor(event.currentTarget) : open(headlampClusters[0].name)
        }
      >
        {t('Go to cluster')}
      </Button>
      {several && (
        <Menu
          anchorEl={menuAnchor}
          open={!!menuAnchor}
          onClose={() => setMenuAnchor(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        >
          <ListSubheader>
            {t('ClusterProfiles for {{cluster}}', { cluster: spokeName })}
          </ListSubheader>
          {headlampClusters.map(cluster => (
            <MenuItem key={cluster.name} onClick={() => open(cluster.name)}>
              <ListItemText
                primary={cluster.namespace}
                secondary={t('Access provider: {{provider}}', { provider: cluster.provider })}
              />
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}
