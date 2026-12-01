import { useEffect, useRef, useState } from 'preact/hooks';

/**
 * Live-Diktat mit der Spracherkennung des Browsers (Web Speech API, Safari/Chrome). Kostenlos, ohne eigenen Server.
 * Zwischenergebnisse werden sofort in das Textfeld geschrieben; endet eine Erkennungssitzung von selbst (Pause,
 * iOS-Zeitlimit), startet sie automatisch neu, bis der Nutzer stoppt. Bereits Erkanntes bleibt dabei erhalten.
 */

interface SpeechAlternative { transcript: string }
interface SpeechResult { isFinal: boolean; length: number; [index: number]: SpeechAlternative }
interface SpeechEvent { resultIndex: number; results: { length: number; [index: number]: SpeechResult } }
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onstart: (() => void) | null; onend: (() => void) | null; onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: { error: string; message?: string }) => void) | null; onspeechstart: (() => void) | null; onspeechend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const speechSupported = () => ctor() !== null;

/** Fügt Teilstücke mit genau einem Leerzeichen zusammen. */
export function joinSpeech(...parts: string[]): string {
  return parts.map((part) => part.trim()).filter(Boolean).join(' ').replace(/\s+([,.!?;:])/g, '$1');
}

/**
 * Baut den Text einer Sitzung aus allen Ergebnissen. Safari liefert im Dauermodus teils kumulative Ergebnisse
 * (jedes enthält den ganzen bisherigen Satz) – dann ersetzt ein längeres Ergebnis das vorherige statt es zu doppeln.
 */
export function sessionTranscript(results: Array<{ transcript: string; isFinal: boolean }>): string {
  let text = '';
  for (const result of results) {
    const piece = result.transcript.trim();
    if (!piece) continue;
    if (text && piece.toLowerCase().startsWith(text.toLowerCase())) text = piece;
    else if (text && text.toLowerCase().endsWith(piece.toLowerCase())) continue;
    else text = joinSpeech(text, piece);
  }
  return text;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Mikrofonzugriff wurde nicht erlaubt. In den Browser- bzw. iOS-Einstellungen für diese Seite das Mikrofon freigeben.',
  'service-not-allowed': 'Die Spracherkennung ist in dieser Ansicht gesperrt. Öffne Agentix in Safari oder nutze das Mikrofon der Tastatur.',
  'audio-capture': 'Kein Mikrofon gefunden.',
  network: 'Die Spracherkennung braucht eine Internetverbindung.',
  'language-not-supported': 'Diese Sprache wird von der Spracherkennung nicht unterstützt.',
};

export type DictationState = 'idle' | 'starting' | 'listening' | 'unsupported';

export function useDictation({ getText, setText, onError }: { getText: () => string; setText: (text: string) => void; onError: (message: string) => void }) {
  const [state, setState] = useState<DictationState>(() => (speechSupported() ? 'idle' : 'unsupported'));
  const [hearing, setHearing] = useState(false);
  const session = useRef<{ recognition: Recognition | null; base: string; committed: string; shown: string; wanted: boolean; restarts: number; startedAt: number } | null>(null);

  const finishSession = () => {
    const current = session.current; if (!current) return;
    current.committed = joinSpeech(current.committed, current.shown);
    current.shown = '';
  };

  const begin = () => {
    const Recognition = ctor(); const current = session.current;
    if (!Recognition || !current) return;
    const recognition = new Recognition();
    recognition.lang = document.documentElement.lang === 'de' ? 'de-DE' : navigator.language || 'de-DE';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => { setState('listening'); current.startedAt = Date.now(); };
    recognition.onspeechstart = () => setHearing(true);
    recognition.onspeechend = () => setHearing(false);
    recognition.onresult = (event) => {
      const results: Array<{ transcript: string; isFinal: boolean }> = [];
      for (let i = 0; i < event.results.length; i += 1) results.push({ transcript: event.results[i][0]?.transcript ?? '', isFinal: event.results[i].isFinal });
      current.shown = sessionTranscript(results);
      setHearing(true);
      setText(joinSpeech(current.base, current.committed, current.shown));
    };
    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return; // Pause → Neustart in onend
      current.wanted = false;
      onError(ERRORS[event.error] ?? `Spracherkennung: ${event.error}`);
    };
    recognition.onend = () => {
      finishSession(); setHearing(false);
      // Sitzungen enden nach Pausen oder Zeitlimits von selbst – fortsetzen, solange der Nutzer nicht gestoppt hat.
      if (current.wanted && current.restarts < 40 && session.current === current) {
        current.restarts += 1;
        // Endet eine Sitzung sofort wieder (Dienst blockiert), nicht endlos neu starten.
        if (Date.now() - current.startedAt < 400) current.restarts += 5;
        setTimeout(() => { if (current.wanted && session.current === current) begin(); }, 120);
        return;
      }
      if (session.current === current) session.current = null;
      setState(speechSupported() ? 'idle' : 'unsupported');
    };
    current.recognition = recognition;
    try { recognition.start(); } catch (error) { current.wanted = false; session.current = null; setState('idle'); onError(error instanceof Error ? error.message : String(error)); }
  };

  const start = () => {
    if (!speechSupported()) { onError('Dieser Browser bietet keine Spracherkennung. Auf dem iPhone funktioniert sie in Safari; alternativ das Mikrofon der Tastatur nutzen.'); return; }
    if (session.current) return;
    const text = getText();
    session.current = { recognition: null, base: text.trim(), committed: '', shown: '', wanted: true, restarts: 0, startedAt: Date.now() };
    setState('starting');
    begin();
  };

  /** Beendet das Diktat; der zuletzt erkannte Text bleibt im Feld. */
  const stop = () => {
    const current = session.current; if (!current) return;
    current.wanted = false;
    try { current.recognition?.stop(); } catch { /* bereits beendet */ }
    setState('idle'); setHearing(false);
  };

  /** Bricht sofort ab (z. B. beim Senden oder wenn der Nutzer selbst tippt). */
  const cancel = () => {
    const current = session.current; if (!current) return;
    current.wanted = false; session.current = null;
    try { current.recognition?.abort(); } catch { /* bereits beendet */ }
    setState(speechSupported() ? 'idle' : 'unsupported'); setHearing(false);
  };

  useEffect(() => () => { const current = session.current; if (current) { current.wanted = false; try { current.recognition?.abort(); } catch { /* egal */ } } }, []);
  return { state, hearing, active: state === 'starting' || state === 'listening', start, stop, cancel };
}
