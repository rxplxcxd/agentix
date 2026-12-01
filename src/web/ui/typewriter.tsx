import { useEffect, useRef, useState } from 'preact/hooks';
import { useMedia } from '../hooks';
import { Markdown } from './markdown';

/**
 * Fortschritt der zuletzt getippten Antwort: Wenn die gestreamte Antwort durch die gespeicherte Nachricht ersetzt wird,
 * schreibt die Schreibmaschine an derselben Stelle weiter, statt neu zu beginnen oder zu springen.
 */
let live: { text: string; shown: number } | null = null;

function startFor(text: string) {
  if (!live) return 0;
  const prefix = live.text.slice(0, Math.min(live.text.length, 80));
  return prefix && text.startsWith(prefix) ? Math.min(live.shown, text.length) : 0;
}

/**
 * Antwort mit Schreibmaschinen-Effekt. Die Geschwindigkeit passt sich dem Rückstand an:
 * mindestens ~70 Zeichen/s, bei langen Texten so schnell, dass der Rest in ≈ 1,6 s steht –
 * die Animation verzögert also nie spürbar, was bereits vorliegt. Bei „Bewegung reduzieren“ sofort vollständig.
 */
export function TypedMarkdown({ text, animate, streaming = false }: { text: string; animate: boolean; streaming?: boolean }) {
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const active = animate && !reduced;
  const [shown, setShown] = useState(() => (active ? startFor(text) : text.length));
  const target = useRef(text); target.current = text;
  const position = useRef(shown);
  useEffect(() => {
    if (!active) { position.current = text.length; setShown(text.length); return; }
    let frame = 0; let last = performance.now(); let carry = 0; let lastPaint = 0;
    const tick = (now: number) => {
      const goal = target.current.length;
      const dt = Math.min(64, now - last); last = now;
      if (position.current < goal) {
        const backlog = goal - position.current;
        const perSecond = Math.max(70, backlog / 1.6);
        carry += (perSecond * dt) / 1000;
        const step = Math.floor(carry);
        if (step > 0) {
          carry -= step;
          let next = Math.min(goal, position.current + step);
          // Nicht mitten in einem Markdown-Steuerzeichen anhalten (vermeidet kurz sichtbare ** oder `).
          while (next < goal && /[*_`~[\]]/.test(target.current[next - 1] ?? '')) next += 1;
          position.current = next;
          live = { text: target.current, shown: next };
          if (now - lastPaint > 30 || next >= goal) { lastPaint = now; setShown(next); }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [active]);
  const typing = active && (shown < text.length || streaming);
  return <div class={`typed ${typing ? 'is-typing' : ''}`}><Markdown text={active ? text.slice(0, shown) : text} caret={typing} /></div>;
}
