/** Fertige, bearbeitbare Automationsvorlagen (nur Schritte, die die Engine wirklich ausführen kann). */
import type { WorkflowDef } from './workflow';

export interface WorkflowTemplate { id: string; title: string; description: string; category: 'Smart Home' | 'Routinen' | 'GitHub' | 'Überwachung' | 'Recherche' | 'Produktivität'; needs: string[]; def: WorkflowDef }

const zone = 'Europe/Berlin';

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'evening-light', title: 'Abends Licht an', category: 'Smart Home', needs: ['Home Assistant'],
    description: 'Wenn jemand nach Hause kommt: Ist das Wohnzimmerlicht aus, einschalten – nach 22 Uhr gedimmt.',
    def: { version: 1, trigger: { kind: 'ha-state', entity: 'person.ich', to: 'home' }, vars: { licht: 'light.wohnzimmer' }, steps: [
      { id: 's1', type: 'ha-get', entity: '{{licht}}', saveAs: 'lampe' },
      { id: 's2', type: 'if', when: { match: 'all', items: [{ left: '{{lampe.state}}', op: '==', right: 'off' }] }, then: [
        { id: 's3', type: 'if', when: { match: 'any', items: [{ left: '{{uhrzeit}}', op: '>=', right: '22:00' }, { left: '{{uhrzeit}}', op: '<', right: '06:00' }] },
          then: [{ id: 's4', type: 'ha-call', domain: 'light', service: 'turn_on', entity: '{{licht}}', data: { brightness_pct: '25' }, retries: 2 }],
          else: [{ id: 's5', type: 'ha-call', domain: 'light', service: 'turn_on', entity: '{{licht}}', data: { brightness_pct: '80' }, retries: 2 }] },
      ], else: [] },
    ] },
  },
  {
    id: 'morning-brief', title: 'Morgendliche Zusammenfassung', category: 'Routinen', needs: ['Cloud-Worker', 'Web-Push (optional)'],
    description: 'Jeden Morgen um 7:30 fasst ein Agent offene Aufgaben und Projekt-Neuigkeiten zusammen und benachrichtigt dich.',
    def: { version: 1, trigger: { kind: 'schedule', schedule: { kind: 'daily', time: '07:30', timeZone: zone } }, steps: [
      { id: 's1', type: 'agent', prompt: 'Fasse meine offenen Aufgaben, laufenden Aufträge und die wichtigsten Änderungen in meinen Projekten seit gestern knapp zusammen. Gib eine priorisierte Liste für heute aus.', capabilities: ['plan'] },
      { id: 's2', type: 'notify', title: 'Dein Morgenbriefing läuft', body: 'Die Zusammenfassung erscheint gleich im Chat.' },
    ] },
  },
  {
    id: 'pr-review', title: 'Pull Requests prüfen', category: 'GitHub', needs: ['Cloud-Worker'],
    description: 'Bei neuem Pull Request: Änderungen analysieren, passende Prüfungen ausführen, Probleme zusammenfassen und benachrichtigen.',
    def: { version: 1, trigger: { kind: 'github', event: 'pull_request', repo: 'owner/repo' }, steps: [
      { id: 's1', type: 'agent', prompt: 'Prüfe Pull Request #{{ereignis.number}} „{{ereignis.title}}“ in {{ereignis.repo}}: Änderungen lesen, vorhandene Tests ausführen, Risiken und Probleme mit Dateipfaden zusammenfassen. Nichts mergen.', capabilities: ['coding'] },
      { id: 's2', type: 'notify', title: 'PR wird geprüft', body: '#{{ereignis.number}} {{ereignis.title}}' },
    ] },
  },
  {
    id: 'site-monitor', title: 'Website überwachen', category: 'Überwachung', needs: [],
    description: 'Stündlich prüfen, ob eine Seite erreichbar ist; bei Fehler sofort benachrichtigen (mit zwei Wiederholungen).',
    def: { version: 1, trigger: { kind: 'schedule', schedule: { kind: 'interval', hours: 1 } }, vars: { url: 'https://example.com' }, steps: [
      { id: 's1', type: 'http', method: 'GET', url: '{{url}}', saveAs: 'antwort', retries: 2, timeoutSec: 30, onError: 'continue' },
      { id: 's2', type: 'if', when: { match: 'any', items: [{ left: '{{antwort.status}}', op: 'empty' }, { left: '{{antwort.status}}', op: '>=', right: '400' }] },
        then: [{ id: 's3', type: 'notify', title: 'Website nicht erreichbar', body: '{{url}} antwortet mit {{antwort.status}}' }], else: [] },
    ] },
  },
  {
    id: 'weekly-research', title: 'Wöchentlicher Recherche-Überblick', category: 'Recherche', needs: ['Cloud-Worker'],
    description: 'Jeden Montag recherchiert ein Agent ein Thema mit Quellen und legt den Bericht ab.',
    def: { version: 1, trigger: { kind: 'schedule', schedule: { kind: 'weekly', weekday: 1, time: '08:15', timeZone: zone } }, vars: { thema: 'kostenlose KI-Modelle und neue Free-Tier-Angebote' }, steps: [
      { id: 's1', type: 'agent', prompt: 'Recherchiere Neuigkeiten der letzten Woche zu: {{thema}}. Belege jede Aussage mit Quelle und speichere den Bericht als research-report.md.', capabilities: ['research'] },
    ] },
  },
  {
    id: 'approval-cleanup', title: 'Aufräumen mit Rückfrage', category: 'Produktivität', needs: ['Cloud-Worker'],
    description: 'Freitags fragt Agentix, ob alte Branches aufgeräumt werden sollen – nur nach deiner Freigabe startet der Agent.',
    def: { version: 1, trigger: { kind: 'schedule', schedule: { kind: 'weekly', weekday: 5, time: '16:00', timeZone: zone } }, steps: [
      { id: 's1', type: 'approval', question: 'Sollen agentix/…-Branches älter als 14 Tage gelöscht werden?' },
      { id: 's2', type: 'agent', prompt: 'Liste alle Branches mit Präfix agentix/, die älter als 14 Tage und bereits gemergt sind, und lösche nur diese. Berichte, was gelöscht wurde.', capabilities: ['coding'] },
    ] },
  },
];
