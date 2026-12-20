import { registerRoute, registerSidebarEntry } from '@kinvolk/headlamp-plugin/lib';
import type { ReactNode } from 'react';
import OCMPage from './common/OCMPage';
import { type OCMPageName, pageRoles } from './sidebar';

/** Registers a route of a page. It reads the same clusters as the page's sidebar entry needs. */
export function registerPageRoute(
  page: OCMPageName,
  path: string,
  title: string,
  content: () => ReactNode,
  name: string = page
) {
  registerRoute({
    path,
    name,
    sidebar: page,
    exact: true,
    component: () => (
      <OCMPage clusterRole={pageRoles[page]} title={title}>
        {content()}
      </OCMPage>
    ),
  });
}

/** Registers a page's sidebar entry, in menu order, and its route at `/ocm/<page>`. */
export function registerPage(
  page: OCMPageName,
  label: string,
  content: () => ReactNode,
  title = label
) {
  const path = '/ocm/' + page.slice('ocm-'.length);
  registerSidebarEntry({ parent: 'ocm', name: page, label, url: path });
  registerPageRoute(page, path, title, content);
}
