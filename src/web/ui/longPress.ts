/**
 * Langes Drücken (iOS-Kontextmenü-Gefühl) ohne Scrollen oder Textauswahl zu stören: startet nur bei Touch/Stift,
 * bricht bei Bewegung > 8 px, Loslassen oder Scrollen ab. Der folgende Klick wird unterdrückt. Rechtsklick am Desktop
 * öffnet dasselbe Menü.
 */
import { useRef } from 'preact/hooks';

export function useLongPress(onLongPress: () => void, delay = 480) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const clear = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; start.current = null; };
  return {
    onPointerDown: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return;
      fired.current = false; start.current = { x: event.clientX, y: event.clientY };
      timer.current = setTimeout(() => { fired.current = true; timer.current = null; try { navigator.vibrate?.(8); } catch { /* nicht unterstützt */ } onLongPress(); }, delay);
    },
    onPointerMove: (event: PointerEvent) => { if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 8) clear(); },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    onContextMenu: (event: MouseEvent) => { event.preventDefault(); clear(); onLongPress(); },
    /** Im onClick des Elements aufrufen: true = Klick ignorieren (war ein langes Drücken). */
    consumed: () => { if (fired.current) { fired.current = false; return true; } return false; },
  };
}
