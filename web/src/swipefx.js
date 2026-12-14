// The show around a wipe: a round sign that grows with the finger and pops when letting go would do something, the
// song flying out and the next one in, a cover jumping into the queue. All off with Settings > Animations.
const ICON = {
  queue: '<path d="M4 6h11M4 12h11M4 18h7M18 13v8M14 17h8"/>',
  next: '<path d="M5 5l10 7-10 7z" fill="currentColor"/><path d="M19 5v14"/>',
  prev: '<path d="M19 5L9 12l10 7z" fill="currentColor"/><path d="M5 5v14"/>',
  up: '<path d="M5 14l7-7 7 7M5 20l7-7 7 7"/>',
};
const SPRING = 'cubic-bezier(.34, 1.56, .64, 1)';
export const still = () => document.documentElement.dataset.motion === 'reduce';

// the sign sits where the finger pulls from: the other side of the direction of the wipe
export function sign(el, dir, icon) {
  if (still() || !ICON[icon]) return null;
  const r = el.getBoundingClientRect();
  const node = document.createElement('div');
  node.className = `swipe-sign ${dir}`;
  node.innerHTML = `<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${ICON[icon]}</svg>`;
  node.style.left = `${dir === 'right' ? r.left + 14 : dir === 'left' ? Math.min(innerWidth, r.right) - 78 : innerWidth / 2 - 32}px`;
  node.style.top = `${dir === 'up' ? r.top - 76 : r.top + r.height / 2 - 32}px`;
  document.body.appendChild(node);
  let armed = false, gone = false;
  return {
    set(progress) {
      const p = Math.min(1, progress), now = progress >= 1;
      node.style.opacity = String(Math.min(1, p * 1.6));
      node.style.setProperty('--p', p);
      node.style.transform = `scale(${0.3 + p * 0.7}) rotate(${(1 - p) * (dir === 'left' ? 90 : -90)}deg)`;
      if (now === armed) return;
      armed = now;
      node.classList.toggle('armed', now);
      if (now) { node.style.transform = ''; navigator.vibrate?.(12); }
    },
    end(fired) {
      if (gone) return;
      gone = true;
      const from = getComputedStyle(node).transform;
      node.animate([{ transform: from, opacity: node.style.opacity }, { transform: fired ? 'scale(2.2)' : 'scale(.2)', opacity: 0 }], { duration: fired ? 420 : 180, easing: 'ease-out' }).onfinish = () => node.remove();
      setTimeout(() => node.remove(), 600); // a page in the background does not finish animations
    },
  };
}

// the old content shoots out, the action changes it, the new one springs in from the other side
export function flyThrough(el, dir, shown, action) {
  if (still() || !el) { action(); return; }
  const way = dir === 'left' ? -1 : 1;
  const out = el.animate([{ transform: `translateX(${shown}px)`, opacity: 1 }, { transform: `translateX(${way * 75}%) rotate(${way * 6}deg)`, opacity: 0 }], { duration: 140, easing: 'ease-in', fill: 'forwards' });
  setTimeout(() => {
    action();
    out.cancel();
    el.animate([{ transform: `translateX(${-way * 75}%) scale(.8)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 460, easing: SPRING });
    const bar = el.closest('.player');
    bar?.animate([{ boxShadow: '0 0 0 0 var(--accent)' }, { boxShadow: '0 0 34px 6px var(--accent)' }, { boxShadow: '0 0 0 0 transparent' }], { duration: 600, easing: 'ease-out' });
  }, 140);
}

// the cover of a row jumps in an arc into the small player
export function flyToQueue(row) {
  const bar = document.querySelector('.player');
  if (still() || !row || !bar) return;
  const pic = row.querySelector('.row-main img, .row-main .cover, .row-main > :first-child') || row;
  const a = pic.getBoundingClientRect(), b = bar.getBoundingClientRect();
  const ghost = pic.cloneNode(true);
  ghost.className = `${ghost.className || ''} swipe-ghost`;
  Object.assign(ghost.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${Math.min(a.width, 56)}px`, height: `${Math.min(a.height, 56)}px` });
  document.body.appendChild(ghost);
  const dx = b.left + 30 - a.left, dy = b.top + 8 - a.top;
  ghost.animate([
    { transform: 'none' },
    { transform: `translate(${dx * 0.3 + 120}px, ${Math.min(dy * 0.2, 0) - 90}px) scale(1.7) rotate(180deg)`, offset: 0.45 },
    { transform: `translate(${dx}px, ${dy}px) scale(.35) rotate(360deg)` },
  ], { duration: 720, easing: 'cubic-bezier(.45, .05, .35, 1)' }).onfinish = () => {
    ghost.remove();
    bar.animate([{ transform: 'none' }, { transform: 'scale(1.06)' }, { transform: 'scale(.98)' }, { transform: 'none' }], { duration: 380, easing: 'ease-out' });
  };
  setTimeout(() => ghost.remove(), 1200);
}
