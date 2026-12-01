import { useEffect, useRef, useState } from 'preact/hooks';

/**
 * Denk-Indikator: drei Punkte, die zwischen mehreren Formen fließend wechseln (Welle, Orbit, Verschmelzen, Blinken,
 * Pendel). Nur transform/opacity werden animiert – läuft auf dem Compositor mit 60 fps. Die Texte darunter sind
 * ausschließlich echte Zustände, die der Aufrufer übergibt (Phase, Modell, Dauer); sie wechseln nur, wenn es
 * mehrere gibt.
 */
const VARIANTS = ['wave', 'orbit', 'merge', 'blink', 'swing', 'pulse'] as const;
type Variant = (typeof VARIANTS)[number];

function reducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function Thinker({ statuses, meta, size = 'md', class: className }: { statuses: string[]; meta?: string | null; size?: 'sm' | 'md'; class?: string }) {
  const [variant, setVariant] = useState<Variant>(() => VARIANTS[Math.floor(Math.random() * VARIANTS.length)]);
  const [index, setIndex] = useState(0);
  const still = useRef(reducedMotion());
  useEffect(() => {
    if (still.current) return;
    const timer = setInterval(() => setVariant((current) => {
      const options = VARIANTS.filter((item) => item !== current);
      return options[Math.floor(Math.random() * options.length)];
    }), 2800);
    return () => clearInterval(timer);
  }, []);
  const list = statuses.filter(Boolean);
  useEffect(() => {
    if (list.length < 2) { setIndex(0); return; }
    const timer = setInterval(() => setIndex((value) => (value + 1) % list.length), 3200);
    return () => clearInterval(timer);
  }, [list.length]);
  const text = list[index % Math.max(1, list.length)] ?? '';
  return (
    <div class={`thinker-row ${size} ${className ?? ''}`} role="status" aria-live="polite">
      <span class={`thinker v-${still.current ? 'still' : variant}`} aria-hidden="true"><i><b /></i><i><b /></i><i><b /></i></span>
      {text ? <span class="thinker-text" key={text}>{text}</span> : null}
      {meta ? <span class="thinker-meta">{meta}</span> : null}
    </div>
  );
}

/** Sekunden seit einem Zeitpunkt, sekündlich aktualisiert (echte Wartezeit). */
export function useElapsed(since: number | null | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!since) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [since]);
  return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}
