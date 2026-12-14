import { useRef } from 'react';
import { sign, flyThrough } from './swipefx.js';

const phone = () => matchMedia('(max-width: 820px)').matches;

// Wipe gestures on phones: the element follows the finger in the directions that have an action, and past the threshold
// the action runs. `move` picks what moves (default: the touched element itself). The element needs a matching
// `touch-action` in the CSS, or the browser scrolls instead.
// `icons` shows a sign per direction; `through` lets the content fly out and back in while the action changes it
export function useSwipe({ left, right, up, down, move, icons = {}, through = false, threshold = 60 }) {
  const from = useRef(null);
  const style = (el, x, y, back) => {
    if (!el) return;
    el.style.transition = back ? 'transform .28s cubic-bezier(.34,1.56,.64,1)' : 'none';
    el.style.transform = x || y ? `translate3d(${x}px, ${y}px, 0)` : '';
    if (!x && !y) el.classList.remove('swiping', 'armed');
  };
  const reset = (fired) => { const s = from.current; from.current = null; s?.sign?.end(fired); if (s?.el) style(s.el, 0, 0, true); };
  return {
    onTouchStart: (e) => {
      const t = e.touches[0];
      // a touch at the very edge belongs to the system's "back" gesture
      from.current = phone() && e.touches.length === 1 && t.clientX > 20 && t.clientX < innerWidth - 20 && !e.target.closest('input')
        ? { x: t.clientX, y: t.clientY, dir: null, box: e.currentTarget, el: null } : null;
    },
    onTouchMove: (e) => {
      const s = from.current; if (!s) return;
      const t = e.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
      if (!s.dir) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
        const dir = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
        if (!{ left, right, up, down }[dir]) { from.current = null; return; }
        s.dir = dir;
        s.el = move ? move(s.box, dir) : s.box;
        s.el?.classList.add('swiping');
        s.sign = sign(s.box, dir, icons[dir]);
      }
      const along = s.dir === 'left' ? Math.min(0, dx) : s.dir === 'right' ? Math.max(0, dx) : s.dir === 'up' ? Math.min(0, dy) : Math.max(0, dy);
      s.el?.classList.toggle('armed', Math.abs(along) >= threshold);
      const shown = s.dir === 'up' ? Math.max(-44, along / 2) : along * 0.85;
      s.shown = shown;
      s.sign?.set(Math.abs(s.dir === 'up' ? along * 2 : along) / threshold);
      if (s.dir === 'left' || s.dir === 'right') style(s.el, shown, 0); else style(s.el, 0, shown);
    },
    onTouchEnd: (e) => {
      const s = from.current;
      if (!s?.dir) { from.current = null; return; }
      e.preventDefault(); // a wipe is not also a tap
      e.stopPropagation();
      const t = e.changedTouches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
      const fired = { left: -dx, right: dx, up: -dy * 2, down: dy }[s.dir] >= threshold;
      reset(fired);
      if (!fired) return;
      const action = { left, right, up, down }[s.dir];
      if (through && (s.dir === 'left' || s.dir === 'right')) flyThrough(s.el, s.dir, s.shown, action); else action(s.box);
    },
    onTouchCancel: () => reset(false),
  };
}
