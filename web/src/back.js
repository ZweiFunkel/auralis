// The phone's "back" (gesture or button) closes whatever lies on top (full player, sheets, menus) instead of leaving the page.
// Every open overlay gets its own history entry on the same address; going back removes it and closes the overlay.
import { useEffect, useRef } from 'react';

const stack = []; // open overlays, oldest first
let seq = Date.now();

window.addEventListener('popstate', () => {
  const ov = window.history.state?.ov;
  const i = stack.findIndex((s) => s.id === ov);
  for (const s of stack.splice(i + 1).reverse()) s.close();
  if (ov && i < 0) window.history.back(); // left over from an overlay that is already closed: skip it
});

export function useBackClose(open, close) {
  const fn = useRef(close);
  fn.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const id = ++seq;
    stack.push({ id, close: () => fn.current() });
    window.history.pushState({ ...window.history.state, ov: id }, '');
    return () => {
      const i = stack.findIndex((s) => s.id === id);
      if (i < 0) return; // closed by going back: the entry is already gone
      stack.splice(i, 1);
      // closed by a button: drop the entry, unless a link inside the overlay has opened another page meanwhile
      setTimeout(() => { if (window.history.state?.ov === id) window.history.back(); }, 0);
    };
  }, [open]);
}
