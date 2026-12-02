/** Reine Textaufbereitung für Meldungen (ohne Browser-/Firebase-Abhängigkeiten, testbar). */
/** Technische Browser-Meldungen in verständliches Deutsch übersetzen (Inhalt bleibt ehrlich, nur lesbar). */
export function humanizeError(text: string) {
  return text
    .replace(/\b(TypeError: )?(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?)/gi, 'Keine Verbindung')
    .replace(/\bAbortError\b:?/g, 'Abgebrochen');
}

const TECHNICAL = /(HTTP \d{3}|\{\s*"|status[ :=]+\d{3}|stack|at \w+ \(|ECONN|ETIMEDOUT|errno|\bcode[:=]\s*\w+)/i;

/** Kurzer Titel zuerst, Erklärung danach, Technisches in die aufklappbaren Details. */
export function splitMessage(raw: string): { title: string; text: string | null; details: string | null } {
  const message = humanizeError(raw).replace(/\s+/g, ' ').trim();
  if (message.length <= 90 && !TECHNICAL.test(message)) return { title: message, text: null, details: null };
  const cut = (() => {
    // Früheste Satz- oder Sinngrenze zwischen Zeichen 12 und 90.
    const found = [/[.!?](?=\s+[A-ZÄÖÜ„"(])/g, / – /g, /: /g, / (?=\()/g].map((pattern) => { const match = pattern.exec(message); return match && match.index >= 12 && match.index <= 90 ? { at: match.index, len: match[0].length, keep: /[.!?]/.test(match[0]) } : null; }).filter(Boolean) as Array<{ at: number; len: number; keep: boolean }>;
    return found.sort((a, b) => a.at - b.at)[0] ?? null;
  })();
  const title = cut ? message.slice(0, cut.at + (cut.keep ? 1 : 0)).trim() : `${message.slice(0, 80).replace(/\s+\S*$/, '')} …`;
  const rest = cut ? message.slice(cut.at + cut.len).trim() : '';
  // Technisches (Statuscodes, JSON, Fehlerkennungen) in die Details – verständliche Sätze bleiben sichtbar.
  const sentences = rest.split(/(?<=[.!?])\s+/).filter(Boolean);
  const human = sentences.filter((sentence) => !TECHNICAL.test(sentence));
  let text = '';
  for (const sentence of human) { if ((text ? `${text} ${sentence}` : sentence).length > 160) break; text = text ? `${text} ${sentence}` : sentence; }
  if (!text && human.length) text = `${human[0].slice(0, 157)}…`;
  const details = human.length !== sentences.length || text.length < human.join(' ').length || TECHNICAL.test(title) || (!cut && message.length > 80) ? message : null;
  return { title, text: text || null, details };
}

