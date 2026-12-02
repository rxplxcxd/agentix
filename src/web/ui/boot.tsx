import { useEffect, useRef, useState } from 'preact/hooks';

/**
 * Startanimation: Die acht Strahlen des Logos schießen nacheinander aus der Mitte, das Zeichen dreht sich mit
 * leichtem Nachfedern ein, eine Welle läuft nach außen, dann steigt der Schriftzug auf. Läuft nur so lange, wie die
 * App ohnehin lädt (beim ersten Start einer Sitzung mindestens ~1 s), danach blendet sie weich aus.
 */
/** Logo-Kanten (äußeres und inneres Sechseck) – werden nacheinander gezeichnet, danach dreht sich das Zeichen einmal. */
const RAYS = ['M12 3.2l7.6 4.4', 'M19.6 7.6v8.8', 'M19.6 16.4L12 20.8', 'M12 20.8l-7.6-4.4', 'M4.4 16.4V7.6', 'M4.4 7.6L12 3.2', 'M12 8.4l3.2 1.8v3.6L12 15.6l-3.2-1.8v-3.6z'];
const SEEN_KEY = 'agentix-booted';

function minimumDuration() {
  if (typeof window === 'undefined') return 0;
  if ((navigator as Navigator & { webdriver?: boolean }).webdriver) return 0;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 250;
  try { if (sessionStorage.getItem(SEEN_KEY)) return 300; sessionStorage.setItem(SEEN_KEY, '1'); } catch { /* privat */ }
  return 1150;
}

export function BootScreen({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const started = useRef(performance.now());
  const minimum = useRef(minimumDuration());
  useEffect(() => {
    if (!ready) return;
    const wait = Math.max(0, minimum.current - (performance.now() - started.current));
    let done: ReturnType<typeof setTimeout> | undefined;
    const leave = setTimeout(() => { setLeaving(true); done = setTimeout(onDone, minimum.current ? 460 : 0); }, wait);
    return () => { clearTimeout(leave); if (done) clearTimeout(done); };
  }, [ready]);
  return (
    <div class={`boot ${leaving ? 'leave' : ''}`} role="status" aria-label="Agentix startet">
      <div class="boot-stage">
        <span class="boot-ripple" aria-hidden="true" />
        <svg class="boot-logo" viewBox="0 0 24 24" width="64" height="64" aria-hidden="true">
          {RAYS.map((d, index) => <path key={d} d={d} pathLength={1} style={{ '--i': index } as Record<string, number>} />)}
        </svg>
      </div>
      <div class="boot-word" aria-hidden="true">{'Agentix'.split('').map((char, index) => <span key={index} style={{ '--i': index } as Record<string, number>}>{char}</span>)}</div>
    </div>
  );
}
