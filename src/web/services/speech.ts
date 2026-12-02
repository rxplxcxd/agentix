import { useEffect, useRef, useState } from 'preact/hooks';
import { sttProviders, transcribe, TranscribeError } from './transcribe';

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

import { joinSpeech, sessionTranscript } from './speechText';
export { joinSpeech, sessionTranscript };

const ERRORS: Record<string, string> = {
  'not-allowed': 'Mikrofonzugriff wurde nicht erlaubt. In den Browser- bzw. iOS-Einstellungen für diese Seite das Mikrofon freigeben.',
  'service-not-allowed': 'Die Spracherkennung ist in dieser Ansicht gesperrt. Öffne Agentix in Safari oder nutze das Mikrofon der Tastatur.',
  'audio-capture': 'Kein Mikrofon gefunden.',
  network: 'Die Spracherkennung braucht eine Internetverbindung.',
  'language-not-supported': 'Diese Sprache wird von der Spracherkennung nicht unterstützt.',
};

export type DictationState = 'idle' | 'starting' | 'listening' | 'recording' | 'transcribing' | 'unsupported' | 'needs-setup';
export type DictationMode = 'live' | 'record' | 'none';

/** iOS-Home-Bildschirm-App: Web Speech ist dort gesperrt bzw. liefert nichts – Aufnahme + Transkription verwenden. */
export function isIosStandalone() {
  if (typeof window === 'undefined') return false;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = (navigator as unknown as { standalone?: boolean }).standalone === true || window.matchMedia?.('(display-mode: standalone)').matches;
  return ios && standalone;
}
export const recordingSupported = () => typeof window !== 'undefined' && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);

/** Wählt den Diktatweg. Live-Erkennung nur, wo sie zuverlässig ist; sonst echte Aufnahme. */
export function dictationMode(forceRecord = false): DictationMode {
  if (!forceRecord && speechSupported() && !isIosStandalone()) return 'live';
  return recordingSupported() ? 'record' : 'none';
}

/** Bestes Aufnahmeformat dieses Browsers (iOS Safari: audio/mp4). */
export function recorderMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const type of ['audio/webm;codecs=opus', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus', 'audio/webm']) if (MediaRecorder.isTypeSupported?.(type)) return type;
  return '';
}

const MIC_ERRORS: Record<string, string> = {
  NotAllowedError: 'Mikrofonzugriff nicht erlaubt. iPhone: Einstellungen → Safari → Mikrofon (bzw. Einstellungen → Agentix) erlauben, dann erneut tippen.',
  SecurityError: 'Mikrofon ist nur über eine sichere Verbindung (https) nutzbar.',
  NotFoundError: 'Kein Mikrofon gefunden.',
  NotReadableError: 'Das Mikrofon wird gerade von einer anderen App benutzt.',
  OverconstrainedError: 'Das Mikrofon unterstützt die Aufnahmeeinstellungen nicht.',
};

export function useDictation({ getText, setText, onError, onInfo }: { getText: () => string; setText: (text: string) => void; onError: (message: string) => void; onInfo?: (message: string) => void }) {
  const initial = (): DictationState => { const mode = dictationMode(); return mode === 'none' ? 'unsupported' : mode === 'record' && !sttProviders().length ? 'needs-setup' : 'idle'; };
  const [state, setState] = useState<DictationState>(initial);
  const [hearing, setHearing] = useState(false);
  const [level, setLevel] = useState(0);
  const forceRecord = useRef(false);
  const session = useRef<{ recognition: Recognition | null; base: string; committed: string; shown: string; wanted: boolean; restarts: number; startedAt: number; gotResult: boolean } | null>(null);
  const recorder = useRef<{ media: MediaRecorder; stream: MediaStream; chunks: Blob[]; context: AudioContext | null; frame: number; peak: number; timer: ReturnType<typeof setTimeout>; abort: AbortController; cancelled: boolean } | null>(null);
  const lastAudio = useRef<Blob | null>(null);

  // ── Live-Erkennung (Web Speech API) ───────────────────────────────────────────────────────────────────────────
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
      current.gotResult = true;
      setHearing(true);
      setText(joinSpeech(current.base, current.committed, current.shown));
    };
    recognition.onerror = (event) => {
      if (event.error === 'no-speech' || event.error === 'aborted') return; // Pause → Neustart in onend
      current.wanted = false;
      // Live-Erkennung gesperrt (z. B. iOS-WebView/Home-Bildschirm): auf Aufnahme + Transkription umstellen.
      if ((event.error === 'service-not-allowed' || event.error === 'network') && recordingSupported()) {
        forceRecord.current = true; session.current = null;
        if (sttProviders().length) { onInfo?.('Live-Erkennung ist hier gesperrt – Agentix nimmt stattdessen auf und transkribiert.'); void startRecording(); }
        else { setState('needs-setup'); onError(NEEDS_SETUP); }
        return;
      }
      onError(ERRORS[event.error] ?? `Spracherkennung: ${event.error}`);
    };
    recognition.onend = () => {
      finishSession(); setHearing(false);
      if (current.wanted && current.restarts < 40 && session.current === current) {
        current.restarts += 1;
        // Endet eine Sitzung sofort wieder ohne Ergebnis (Dienst blockiert), nicht endlos neu starten.
        if (Date.now() - current.startedAt < 400) current.restarts += 5;
        if (current.restarts > 12 && !current.gotResult && recordingSupported() && sttProviders().length) {
          current.wanted = false; session.current = null; forceRecord.current = true;
          onInfo?.('Die Live-Erkennung liefert nichts – Agentix nimmt stattdessen auf.'); void startRecording(); return;
        }
        setTimeout(() => { if (current.wanted && session.current === current) begin(); }, 120);
        return;
      }
      if (session.current === current) session.current = null;
      setState(initial());
    };
    current.recognition = recognition;
    try { recognition.start(); } catch (error) { current.wanted = false; session.current = null; setState('idle'); onError(error instanceof Error ? error.message : String(error)); }
  };

  // ── Aufnahme + Transkription (iOS-PWA, Browser ohne Live-Erkennung) ─────────────────────────────────────────
  const cleanupRecorder = () => {
    const current = recorder.current; if (!current) return;
    cancelAnimationFrame(current.frame); clearTimeout(current.timer);
    current.stream.getTracks().forEach((track) => track.stop());
    void current.context?.close().catch(() => undefined);
    recorder.current = null; setLevel(0); setHearing(false);
  };

  const runTranscription = async (audio: Blob, abort: AbortController) => {
    setState('transcribing');
    try {
      const { text } = await transcribe(audio, { language: document.documentElement.lang || 'de', signal: abort.signal });
      if (!text) { onError('Keine Sprache erkannt. Näher ans Mikrofon und erneut versuchen.'); return; }
      lastAudio.current = null;
      setText(joinSpeech(getText(), text));
    } catch (error) {
      if (abort.signal.aborted) return;
      const kind = error instanceof TranscribeError ? error.kind : 'network';
      if (kind === 'network' || kind === 'timeout' || kind === 'quota' || kind === 'unavailable') lastAudio.current = audio; // erneut versuchen, ohne neu zu sprechen
      onError(error instanceof Error ? `${error.message}${lastAudio.current ? ' Die Aufnahme bleibt erhalten – Mikrofon erneut tippen, um sie noch einmal zu senden.' : ''}` : String(error));
    } finally {
      setState(initial());
    }
  };

  const startRecording = async () => {
    if (!sttProviders().length) { setState('needs-setup'); onError(NEEDS_SETUP); return; }
    // Fehlgeschlagene Transkription: dieselbe Aufnahme noch einmal senden.
    if (lastAudio.current) { const audio = lastAudio.current; await runTranscription(audio, new AbortController()); return; }
    setState('starting');
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
    catch (error) { setState(initial()); onError(MIC_ERRORS[(error as Error)?.name] ?? `Mikrofon nicht verfügbar: ${(error as Error)?.message ?? error}`); return; }
    const mimeType = recorderMime();
    let media: MediaRecorder;
    try { media = new MediaRecorder(stream, mimeType ? { mimeType } : undefined); }
    catch { stream.getTracks().forEach((track) => track.stop()); setState(initial()); onError('Dieses Gerät unterstützt kein passendes Aufnahmeformat.'); return; }
    const current = { media, stream, chunks: [] as Blob[], context: null as AudioContext | null, frame: 0, peak: 0, timer: setTimeout(() => stop(), 120_000), abort: new AbortController(), cancelled: false };
    recorder.current = current;
    // Echter Pegel aus dem Mikrofon (keine Animation ohne Ton).
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const context = new Ctx(); current.context = context;
      const analyser = context.createAnalyser(); analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0; for (const value of data) { const centered = (value - 128) / 128; sum += centered * centered; }
        const rms = Math.sqrt(sum / data.length);
        current.peak = Math.max(current.peak, rms);
        setLevel(Math.min(1, rms * 6)); setHearing(rms > 0.03);
        current.frame = requestAnimationFrame(tick);
      };
      tick();
    } catch { /* Pegel optional */ }
    media.ondataavailable = (event) => { if (event.data.size) current.chunks.push(event.data); };
    media.onerror = () => { cleanupRecorder(); setState(initial()); onError('Die Aufnahme wurde vom Gerät abgebrochen.'); };
    media.onstop = () => {
      const audio = new Blob(current.chunks, { type: media.mimeType || mimeType || 'audio/webm' });
      const silent = current.context != null && current.peak < 0.015;
      cleanupRecorder();
      if (current.cancelled) { setState(initial()); return; }
      if (!audio.size) { setState(initial()); onError('Die Aufnahme ist leer – das Gerät hat keine Audiodaten geliefert.'); return; }
      if (silent) { setState(initial()); onError('Kein Ton aufgenommen – ist das Mikrofon stummgeschaltet?'); return; }
      void runTranscription(audio, current.abort);
    };
    media.start(1000);
    setState('recording');
  };

  const start = () => {
    const mode = dictationMode(forceRecord.current);
    if (mode === 'none') { onError('Dieser Browser kann weder Sprache erkennen noch aufnehmen. Alternativ das Mikrofon der Tastatur nutzen.'); return; }
    if (mode === 'record') { if (!recorder.current) void startRecording(); return; }
    if (session.current) return;
    session.current = { recognition: null, base: getText().trim(), committed: '', shown: '', wanted: true, restarts: 0, startedAt: Date.now(), gotResult: false };
    setState('starting');
    begin();
  };

  /** Beendet das Diktat; bei Aufnahme folgt die Transkription, erkannter Text bleibt im Feld. */
  const stop = () => {
    if (recorder.current) { try { recorder.current.media.state !== 'inactive' ? recorder.current.media.stop() : cleanupRecorder(); } catch { cleanupRecorder(); } return; }
    const current = session.current; if (!current) return;
    current.wanted = false;
    try { current.recognition?.stop(); } catch { /* bereits beendet */ }
    setState(initial()); setHearing(false);
  };

  /** Bricht sofort ab (z. B. beim Senden oder wenn der Nutzer selbst tippt). */
  const cancel = () => {
    if (recorder.current) { recorder.current.cancelled = true; recorder.current.abort.abort(); try { recorder.current.media.stop(); } catch { cleanupRecorder(); } }
    const current = session.current; if (!current) return;
    current.wanted = false; session.current = null;
    try { current.recognition?.abort(); } catch { /* bereits beendet */ }
    setState(initial()); setHearing(false);
  };

  useEffect(() => () => { const current = session.current; if (current) { current.wanted = false; try { current.recognition?.abort(); } catch { /* egal */ } } if (recorder.current) { recorder.current.cancelled = true; try { recorder.current.media.stop(); } catch { /* egal */ } cleanupRecorder(); } }, []);
  // Schlüssel später entsperrt: Diktat wird verfügbar.
  useEffect(() => { if (state === 'needs-setup' && sttProviders().length) setState('idle'); });
  return { state, hearing, level, active: state === 'starting' || state === 'listening' || state === 'recording', busy: state === 'transcribing', start, stop, cancel, mode: dictationMode(forceRecord.current) };
}

const NEEDS_SETUP = 'Für das Diktat in dieser Ansicht wird ein kostenloser Transkriptionsdienst gebraucht: Groq- oder Gemini-Schlüssel unter „KI einrichten“ hinterlegen und den Tresor entsperren.';
