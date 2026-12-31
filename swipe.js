// ===== Wischen =====
// swipe(node, { left, right, up, down }, moves)
// Jede Richtung ist eine Funktion. moves = { x: Element, y: Element }: was beim Ziehen mit dem Finger mitgeht.
function swipe(node, actions, moves = {}) {
  let startX, startY, startTime, axis = null, active = null;

  node.addEventListener('pointerdown', e => {
    // Leiste zum Spulen und die Reihe "Zuletzt gespielt" haben ihr eigenes Wischen
    if (active !== null || e.target.closest('#seek, .recent')) return;
    active = e.pointerId;
    startX = e.clientX; startY = e.clientY; startTime = e.timeStamp;
    axis = null;
  });

  node.addEventListener('pointermove', e => {
    if (e.pointerId !== active) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (!axis) {
      if (Math.hypot(dx, dy) < 12) return;   // noch zu wenig: könnte auch ein Tippen sein
      axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      node.setPointerCapture(active);
    }
    const target = moves[axis];
    if (!target) return;
    const allowed = axis === 'x' ? (dx < 0 ? actions.left : actions.right) : (dy < 0 ? actions.up : actions.down);
    target.style.transition = 'none';
    target.style.transform = !allowed ? '' : axis === 'x' ? `translateX(${dx}px)` : `translateY(${dy}px)`;
  });

  const end = e => {
    if (e.pointerId !== active) return;
    active = null;
    for (const t of Object.values(moves)) t.style.transition = t.style.transform = '';   // zurück an den Platz, animiert per CSS
    if (!axis) return;
    // Nach dem Wischen kommt oft noch ein "click", den schlucken wir
    const stop = c => { c.stopPropagation(); c.preventDefault(); };
    node.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => node.removeEventListener('click', stop, { capture: true }), 50);
    if (e.type === 'pointercancel') return;

    const way = axis === 'x' ? e.clientX - startX : e.clientY - startY;
    const speed = Math.abs(way) / (e.timeStamp - startTime);   // Pixel pro Millisekunde
    if (Math.abs(way) < 70 && !(speed > 0.5 && Math.abs(way) > 25)) return;   // weit genug ODER schnell genug
    const action = axis === 'x' ? (way < 0 ? actions.left : actions.right) : (way < 0 ? actions.up : actions.down);
    action?.();
  };
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
}
