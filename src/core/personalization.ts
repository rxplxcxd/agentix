/**
 * Eigene Anweisungen: frei formulierter Text des Nutzers (Name der KI, Anrede, Antwortstil, Vorlieben …) plus zwei
 * optionale Kurzfelder. Wird als eigener, klar abgegrenzter Block in jeden Systemprompt (Chat und Agenten) gelegt.
 * Sicherheits-, Kosten- und Werkzeugregeln der Plattform haben immer Vorrang.
 */
export interface Personalization {
  enabled: boolean;
  /** Wie die KI heißen soll (optional, wird auch in der Oberfläche verwendet). */
  assistantName: string;
  /** Wie der Nutzer angesprochen werden möchte (optional). */
  userName: string;
  /** Beliebig langer Freitext. */
  text: string;
  updatedAt: string | null;
}

export const PERSONALIZATION_MAX = 12_000;
export const EMPTY_PERSONALIZATION: Personalization = { enabled: true, assistantName: '', userName: '', text: '', updatedAt: null };

export function hasPersonalization(value: Partial<Personalization> | null | undefined): value is Personalization {
  return Boolean(value && value.enabled !== false && (value.text?.trim() || value.assistantName?.trim() || value.userName?.trim()));
}

/** Systemprompt-Block; leer, wenn nichts eingestellt oder ausgeschaltet ist. */
export function personalizationPrompt(value: Partial<Personalization> | null | undefined, context: 'chat' | 'agent'): string {
  if (!hasPersonalization(value)) return '';
  const lines: string[] = [];
  if (value.assistantName.trim()) lines.push(`Dein Name: ${value.assistantName.trim().slice(0, 60)}`);
  if (value.userName.trim()) lines.push(`Sprich den Nutzer so an: ${value.userName.trim().slice(0, 60)}`);
  if (value.text.trim()) lines.push(value.text.trim().slice(0, PERSONALIZATION_MAX));
  return [
    'Persönliche Anweisungen des Nutzers. Berücksichtige sie in jeder Antwort – Name, Anrede, Sprache, Ton, Länge, Format und Vorlieben.',
    context === 'agent' ? 'Sie bestimmen Kommunikation und Stil, nicht deine Arbeitsregeln: Sicherheits-, Kosten-, Freigabe- und Werkzeugregeln haben Vorrang.' : 'Sicherheits- und Kostenregeln der Plattform haben Vorrang.',
    '<user_instructions>', ...lines, '</user_instructions>',
  ].join('\n');
}
