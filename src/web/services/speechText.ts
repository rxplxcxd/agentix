/** Reine Textfunktionen des Diktats (ohne Browser-Abhängigkeiten, testbar). */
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

