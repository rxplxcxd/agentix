import { useEffect, useRef, useState } from 'preact/hooks';
import { navigate } from '../hooks';
import { user } from '../state';
import { Icon } from '../ui/icons';
import { Button } from '../ui/primitives';

export const ONBOARDED_KEY = 'agentix-onboarded';
export function markOnboarded() { try { localStorage.setItem(ONBOARDED_KEY, '1'); } catch { /* privat */ } }
export function needsOnboarding() {
  try { return !localStorage.getItem(ONBOARDED_KEY) && !(navigator as Navigator & { webdriver?: boolean }).webdriver; } catch { return false; }
}

/** Folie 1: Idee → Agenten → Ergebnis (Karten fliegen ein, Cursor tippt). */
function IdeaArt() {
  return (
    <div class="art art-idea" aria-hidden="true">
      <div class="art-bubble"><span class="art-typing">Bau mir eine Einkaufslisten-App</span></div>
      <div class="art-agents">{['Plant', 'Codet', 'Testet'].map((label, index) => <span key={label} class="art-agent" style={{ '--i': index } as Record<string, number>}><Icon name={['tasks', 'code', 'check'][index]} size={14} />{label}</span>)}</div>
      <div class="art-result"><span class="art-phone"><i /><i /><i /></span><span class="art-check"><Icon name="check" size={16} /></span></div>
    </div>
  );
}

/** Folie 2: Was kostenlos läuft – Handy, Firebase, GitHub-Worker, freie Modelle, mit fließenden Datenpunkten. */
function FreeArt() {
  const nodes = [['user', 'Dein Gerät'], ['cloud', 'Firebase'], ['git', 'GitHub-Worker'], ['brain', 'Freie Modelle']];
  return (
    <div class="art art-flow" aria-hidden="true">
      {nodes.map(([icon, label], index) => (
        <div key={label} class="flow-node" style={{ '--i': index } as Record<string, number>}><span class="flow-icon"><Icon name={icon} size={18} /></span><small>{label}</small>{index < nodes.length - 1 ? <span class="flow-link"><b /></span> : null}</div>
      ))}
      <div class="flow-price"><strong>0 €</strong><small>kein Abo · keine Karte</small></div>
    </div>
  );
}

/** Folie 3: Einrichtung in Schritten (Häkchen erscheinen nacheinander). */
function SetupArt() {
  const steps = ['Anmelden', 'Tresor anlegen', 'GitHub verbinden', 'Worker installieren', 'Modell-Schlüssel'];
  return (
    <div class="art art-steps" aria-hidden="true">
      {steps.map((label, index) => <div key={label} class="art-step" style={{ '--i': index } as Record<string, number>}><span class="art-tick"><Icon name="check" size={12} /></span>{label}</div>)}
      <small class="muted">ca. 10 Minuten · einmalig</small>
    </div>
  );
}

const SLIDES = [
  { title: 'Beschreib es.', em: 'Agenten bauen es.', text: 'Agentix ist eine Plattform für Agentic und Vibe Coding: Deine Agenten planen, programmieren, testen und recherchieren – auch wenn dein Handy aus ist.', art: IdeaArt },
  { title: 'Für immer', em: 'kostenlos.', text: 'Alles läuft in kostenlosen Kontingenten: deine Daten in Firebase, die Worker in GitHub Actions, die Modelle über Free-Tiers. Kostenpflichtiges wird nie automatisch genutzt.', art: FreeArt },
  { title: 'In zehn Minuten', em: 'startklar.', text: 'Die Einrichtung führt dich Schritt für Schritt – mit Erklärungen, Links und Prüfung jedes Schritts. Du brauchst nur ein Google- und ein GitHub-Konto.', art: SetupArt },
];

export function WelcomeView({ onLogin }: { onLogin: () => void }) {
  const [index, setIndex] = useState(0);
  const touch = useRef<number | null>(null);
  const slide = SLIDES[index];
  const last = index === SLIDES.length - 1;
  const finish = () => { markOnboarded(); if (user.value) navigate('setup'); else { navigate('setup'); onLogin(); } };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'ArrowRight') setIndex((value) => Math.min(SLIDES.length - 1, value + 1)); if (event.key === 'ArrowLeft') setIndex((value) => Math.max(0, value - 1)); };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, []);
  const Art = slide.art;
  return (
    <div class="welcome-flow" onTouchStart={(event) => { touch.current = event.touches[0].clientX; }} onTouchEnd={(event) => {
      if (touch.current == null) return; const dx = event.changedTouches[0].clientX - touch.current; touch.current = null;
      if (dx < -50) setIndex(Math.min(SLIDES.length - 1, index + 1)); if (dx > 50) setIndex(Math.max(0, index - 1));
    }}>
      <button type="button" class="link small welcome-skip" onClick={() => { markOnboarded(); navigate('chat'); }}>Überspringen</button>
      <div class="welcome-slide" key={index}>
        <Art />
        <h1>{slide.title} <em>{slide.em}</em></h1>
        <p class="lede">{slide.text}</p>
      </div>
      <div class="welcome-dots" role="tablist" aria-label="Einführung">{SLIDES.map((item, dot) => <button type="button" key={item.title} role="tab" aria-selected={dot === index} aria-label={`Folie ${dot + 1}`} class={dot === index ? 'active' : ''} onClick={() => setIndex(dot)} />)}</div>
      <div class="welcome-actions">
        {index > 0 ? <Button variant="ghost" onClick={() => setIndex(index - 1)}>Zurück</Button> : <span />}
        {last ? <Button variant="primary" icon="sparkle" onClick={finish}>Kostenlos einrichten</Button> : <Button variant="primary" icon="chevron" onClick={() => setIndex(index + 1)}>Weiter</Button>}
      </div>
    </div>
  );
}
