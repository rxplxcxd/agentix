/**
 * Zugangsbedingungen je Anbieter (Stand der Recherche, mit Verlässlichkeit). Ergänzt die Registry um das, was Nutzer vor
 * dem Verbinden wissen müssen: Art des Zugangs, Kreditkarte, kommerzielle Nutzung. „unklar“ bleibt unklar.
 * Quellen und Widersprüche: PROVIDER_CATALOGUE.md.
 */
export type Access = 'anonymous' | 'free-account' | 'trial-credits' | 'paid' | 'local' | 'retired';
export type YesNo = 'yes' | 'no' | 'unclear';
export interface AccessInfo { access: Access; creditCard: YesNo; commercial: YesNo; confidence: 'official' | 'third-party' | 'conflicting'; checkedAt: string; note?: string }

const D = '2026-12-02';
export const PROVIDER_ACCESS: Record<string, AccessInfo> = {
  'github-models': { access: 'retired', creditCard: 'no', commercial: 'unclear', confidence: 'official', checkedAt: D, note: 'Am 30.07.2026 eingestellt.' },
  openrouter: { access: 'free-account', creditCard: 'no', commercial: 'yes', confidence: 'official', checkedAt: D, note: 'Nur „:free“-Modelle; 50 Anfragen/Tag, nach einmalig 10 $ Guthaben 1.000/Tag (Agentix kauft nie).' },
  gemini: { access: 'free-account', creditCard: 'no', commercial: 'unclear', confidence: 'official', checkedAt: D, note: 'Kostenlose Stufe; Google darf Eingaben zur Verbesserung nutzen (laut Bedingungen) – keine vertraulichen Daten.' },
  groq: { access: 'free-account', creditCard: 'no', commercial: 'yes', confidence: 'official', checkedAt: D },
  mistral: { access: 'free-account', creditCard: 'unclear', commercial: 'no', confidence: 'conflicting', checkedAt: D, note: 'Experiment-Plan; eine Drittquelle meldet ab November 2026 Ablehnungen für Gratis-Konten.' },
  huggingface: { access: 'free-account', creditCard: 'no', commercial: 'unclear', confidence: 'conflicting', checkedAt: D, note: 'Kleines Monatsguthaben; eine Drittquelle meldet ab November 2026 Ablehnungen für Gratis-Konten.' },
  'ollama-cloud': { access: 'free-account', creditCard: 'no', commercial: 'unclear', confidence: 'third-party', checkedAt: D },
  'ollama-runner': { access: 'local', creditCard: 'no', commercial: 'yes', confidence: 'official', checkedAt: D, note: 'Läuft im GitHub-Runner (CPU) – langsam, aber ohne Konto beim Modellanbieter.' },
  'ollama-local': { access: 'local', creditCard: 'no', commercial: 'yes', confidence: 'official', checkedAt: D },
  nvidia: { access: 'free-account', creditCard: 'no', commercial: 'no', confidence: 'third-party', checkedAt: D, note: 'Zum Entwickeln und Testen gedacht.' },
  ovhcloud: { access: 'anonymous', creditCard: 'no', commercial: 'unclear', confidence: 'official', checkedAt: D, note: 'Ohne Konto, stark begrenzt (2 Anfragen/Minute je IP und Modell).' },
  zai: { access: 'free-account', creditCard: 'no', commercial: 'unclear', confidence: 'official', checkedAt: D, note: 'Nur die Flash-Modelle sind kostenlos.' },
  cloudflare: { access: 'free-account', creditCard: 'no', commercial: 'yes', confidence: 'official', checkedAt: D, note: 'Tägliches Gratis-Kontingent („Neurons“); Account-ID nötig.' },
  sambanova: { access: 'free-account', creditCard: 'unclear', commercial: 'unclear', confidence: 'conflicting', checkedAt: D },
  cohere: { access: 'free-account', creditCard: 'no', commercial: 'no', confidence: 'official', checkedAt: D, note: 'Trial-Schlüssel nur für Entwicklung und Tests.' },
  pollinations: { access: 'free-account', creditCard: 'no', commercial: 'unclear', confidence: 'conflicting', checkedAt: D, note: 'Quellen widersprechen sich: anonymer Zugang laut neueren Quellen entfernt, kostenloser Schlüssel über enter.pollinations.ai.' },
  siliconflow: { access: 'free-account', creditCard: 'no', commercial: 'unclear', confidence: 'third-party', checkedAt: D, note: 'Einige kleinere Modelle kostenlos nach Identitätsprüfung; genaue Limits nicht öffentlich bestätigt.' },
  openai: { access: 'paid', creditCard: 'yes', commercial: 'yes', confidence: 'official', checkedAt: D },
  deepseek: { access: 'paid', creditCard: 'yes', commercial: 'yes', confidence: 'official', checkedAt: D },
  kimi: { access: 'paid', creditCard: 'yes', commercial: 'yes', confidence: 'official', checkedAt: D },
  together: { access: 'paid', creditCard: 'yes', commercial: 'yes', confidence: 'official', checkedAt: D },
  cerebras: { access: 'trial-credits', creditCard: 'yes', commercial: 'unclear', confidence: 'conflicting', checkedAt: D, note: 'Laut mehreren Quellen seit Juli 2026 Testguthaben nur mit Zahlungsmethode; andere nennen noch 1 Mio. Tokens/Tag – Agentix sperrt den Anbieter vorsichtshalber.' },
};

export const ACCESS_LABEL: Record<Access, string> = { anonymous: 'ohne Konto', 'free-account': 'kostenloses Konto', 'trial-credits': 'nur Testguthaben', paid: 'kostenpflichtig', local: 'lokal', retired: 'eingestellt' };
export const accessFor = (templateId: string): AccessInfo | null => PROVIDER_ACCESS[templateId] ?? null;
