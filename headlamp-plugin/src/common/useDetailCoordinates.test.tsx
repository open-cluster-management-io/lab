import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route } from 'react-router-dom';
import { expect, it } from 'vitest';
import { useDetailCoordinates } from './useDetailCoordinates';

it('lets Headlamp resolve a grouped route and honors a resource selected in a Map drawer', () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={['/c/hub+east+west/ocm/manifestwork/east/rollout']}>
      <Route path="/c/:cluster/ocm/manifestwork/:namespace/:name">{children}</Route>
    </MemoryRouter>
  );
  const { result, rerender } = renderHook(useDetailCoordinates, { wrapper, initialProps: {} });
  expect(result.current).toEqual({ name: 'rollout', namespace: 'east' });
  rerender({ cluster: 'west', namespace: 'default', name: 'web' });
  expect(result.current).toEqual({ cluster: 'west', namespace: 'default', name: 'web' });
});
