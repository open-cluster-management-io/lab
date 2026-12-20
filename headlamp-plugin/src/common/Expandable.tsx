import { ReactNode, useState } from 'react';

/** Start potentially expensive watches only while the section is open. */
export function Expandable({ title, children }: { title: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary style={{ cursor: 'pointer' }}>{title}</summary>
      {open && children}
    </details>
  );
}
