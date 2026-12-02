import { describe, expect, it } from 'vitest';
import { addCapability, CAPABILITIES, capabilitiesFromModes, extractMentions, integrationCapabilities, keepModel, mentionAt, planExecution, searchCapabilities } from '../../src/core/capabilities';
import { contextBudget, exactCalculations, focusText, keywords, pickRepoFiles, rankSources, researchQueries, sourceContext, treeSummary } from '../../src/core/chatContext';

describe('Fähigkeiten-Registry', () => {
  it('jede Fähigkeit hat eine eindeutige ID und @-Namen ohne Leerzeichen', () => {
    expect(new Set(CAPABILITIES.map((item) => item.id)).size).toBe(CAPABILITIES.length);
    expect(new Set(CAPABILITIES.map((item) => item.mention.toLowerCase())).size).toBe(CAPABILITIES.length);
    for (const item of CAPABILITIES) {
      expect(item.mention).not.toMatch(/\s/);
      // Chat-Stufen brauchen eine Chat-Ausführung, Agent-Stufen keine.
      if (item.tier === 'agent') expect(item.chat).toBeNull(); else expect(item.chat).not.toBeNull();
    }
  });

  it('Chat-Fähigkeiten verlangen kein Tool Calling vom Chatmodell', () => {
    for (const item of CAPABILITIES.filter((entry) => entry.tier !== 'agent')) expect(item.requires.chatModel).not.toContain('tools');
  });

  it('@-Menü: Suche nach Name, Alias und Umlauten', () => {
    expect(searchCapabilities('web')[0].id).toBe('web');
    expect(searchCapabilities('deep')[0].id).toBe('research');
    expect(searchCapabilities('uebersetzen')[0].id).toBe('translate');
    expect(searchCapabilities('Übers')[0].id).toBe('translate');
    expect(searchCapabilities('xyzunbekannt')).toEqual([]);
  });

  it('erkennt das offene @-Wort am Cursor, nicht aber E-Mail-Adressen', () => {
    expect(mentionAt('Bitte @Web', 10)).toEqual({ start: 6, query: 'Web' });
    expect(mentionAt('@', 1)).toEqual({ start: 0, query: '' });
    expect(mentionAt('mail an a@b', 11)).toBeNull();
    expect(mentionAt('@Web und mehr', 13)).toBeNull();
  });

  it('übernimmt getippte Erwähnungen und entfernt sie aus dem Text', () => {
    const result = extractMentions('@Websuche Wie hoch ist der Mount Everest? @unbekannt');
    expect(result.ids).toEqual(['web']);
    expect(result.text).toBe('Wie hoch ist der Mount Everest? @unbekannt');
    expect(extractMentions('Fehler in @coding finden').ids).toEqual(['coding']);
  });

  it('Ersetzungsregeln: Deep Research ersetzt Websuche, nicht umgekehrt', () => {
    expect(addCapability(['web'], 'research')).toEqual({ selected: ['research'], note: 'Deep Research ersetzt Websuche.' });
    expect(addCapability(['research'], 'web')).toEqual({ selected: ['research'], note: 'Deep Research enthält Websuche bereits.' });
    expect(addCapability(['web'], 'calc').selected).toEqual(['web', 'calc']);
  });

  it('Chat-Fähigkeiten bleiben im Chat, Agent-Fähigkeiten aktivieren den Agentenmodus', () => {
    const chat = planExecution(['web', 'calc'], 'Wie viel sind 19 % von 250?', false);
    expect(chat.agent).toBe(false);
    expect(chat.pipelines).toEqual(['web', 'calc']);
    const coding = planExecution(['web', 'coding'], 'Baue eine App', false);
    expect(coding.agent).toBe(true);
    expect(coding.reason).toContain('Coding');
    expect(coding.modes).toEqual(['web-research', 'coding']);
  });

  it('assisted: einfache Repository-Frage im Chat, Änderungswunsch eskaliert zum Agenten', () => {
    expect(planExecution(['repo'], 'Wie ist die Ordnerstruktur aufgebaut?', false).agent).toBe(false);
    const change = planExecution(['repo'], 'Behebe den Fehler in der Login-Seite und committe', false);
    expect(change.agent).toBe(true);
    expect(change.reason).toMatch(/Agent/);
    expect(planExecution(['research'], 'Recherchiere X und speichere den Bericht als PDF', false).agent).toBe(true);
    expect(planExecution(['research'], 'Recherchiere aktuelle Angebote und fasse sie zusammen', false).agent).toBe(false);
  });

  it('manuell eingeschalteter Agentenmodus bleibt an', () => {
    expect(planExecution(['translate'], 'Übersetze das', true).agent).toBe(true);
  });

  it('gewähltes Modell bleibt, wenn es die Anforderungen erfüllt – sonst ehrlicher Grund', () => {
    expect(keepModel({ label: 'A', capabilities: ['chat', 'tools'] }, ['tools'])).toEqual({ keep: true, reason: null });
    expect(keepModel({ label: 'B', capabilities: ['chat'] }, ['tools'])).toEqual({ keep: false, reason: 'B kann keine Werkzeuge aufrufen' });
    expect(keepModel({ label: 'C', capabilities: ['chat'] }, []).keep).toBe(true);
  });

  it('alte Modi (Vorlagen) werden auf Fähigkeiten abgebildet', () => {
    expect(capabilitiesFromModes(['deep-research', 'coding'])).toEqual(['research', 'coding']);
  });

  it('installierte Integrationen werden zu Agent-Fähigkeiten, deaktivierte fehlen', () => {
    const list = integrationCapabilities([
      { id: 'notion', enabled: true, manifest: { name: 'Notion', description: 'Seiten lesen' } },
      { id: 'slack', enabled: false, manifest: { name: 'Slack' } },
      { id: 'pg', enabled: true, manifest: { name: 'PostgreSQL (MCP)' } },
    ]);
    expect(list.map((item) => [item.id, item.mention, item.tier])).toEqual([['int:notion', 'Notion', 'agent'], ['int:pg', 'PostgreSQL', 'agent']]);
  });
});

describe('Deterministischer Chat-Kontext', () => {
  it('Schlüsselwörter ohne Füllwörter, Zitate zuerst', () => {
    expect(keywords('Was ist der "Mount Everest" und wie hoch ist er 2026?')).toEqual(['Mount Everest', 'Mount', 'Everest', 'hoch', '2026?'.replace('?', '')]);
  });

  it('Suchanfragen: Frage, Schlüsselwörter, bei „aktuell“ mit Jahr', () => {
    const queries = researchQueries('Welche aktuellen kostenlosen Cloud-GPU-Angebote gibt es für Studenten?', 'research', new Date('2026-12-02'));
    expect(queries[0]).toContain('Cloud-GPU');
    expect(queries.some((query) => query.endsWith('2026'))).toBe(true);
    expect(researchQueries('Hallo Welt Test', 'web').length).toBeLessThanOrEqual(2);
  });

  it('Quellen: Duplikate raus, relevante zuerst, Nummern und Budget', () => {
    const docs = [
      { title: 'Katzen', url: 'https://a.example/katzen', text: 'Über Katzen.', origin: 'X' },
      { title: 'GPU Angebote', url: 'https://b.example/gpu', text: 'Kostenlose GPU Angebote für Studenten.', origin: 'X' },
      { title: 'GPU Angebote Kopie', url: 'https://www.b.example/gpu/', text: 'Kopie', origin: 'Y' },
      { title: 'Leer', url: 'https://c.example', text: '  ', origin: 'X' },
    ];
    expect(rankSources(docs, 'kostenlose GPU Angebote').map((doc) => doc.title)).toEqual(['GPU Angebote', 'Katzen']);
    const { context, used } = sourceContext(docs, 'kostenlose GPU Angebote', 4000);
    expect(used.map((doc) => doc.n)).toEqual([1, 2]);
    expect(context.startsWith('[1] GPU Angebote – https://b.example/gpu')).toBe(true);
  });

  it('Fokus: Absätze mit Schlüsselwörtern bleiben bei knappem Budget erhalten', () => {
    const text = ['Einleitung ohne Bezug.', 'Der Preis der GPU liegt bei 0 Euro.', 'Noch ein Absatz ohne Bezug zu irgendwas.'].join('\n\n');
    expect(focusText(text, 'GPU Preis', 40)).toBe('Der Preis der GPU liegt bei 0 Euro.');
  });

  it('Kontextbudget richtet sich nach dem Kontextfenster (mit Unter- und Obergrenze)', () => {
    expect(contextBudget({ contextWindow: 8192 })).toBe(5266);
    expect(contextBudget({ contextWindow: 4096 })).toBe(3500);
    expect(contextBudget({ contextWindow: 131072 })).toBe(60000);
    expect(contextBudget({ contextWindow: 32768 })).toBe(Math.floor((32768 - 5000) * 3 * 0.55));
    expect(contextBudget(null)).toBe(5266);
  });

  it('Repository: Schlüsseldateien und erwähnte Dateien, keine Lockfiles/Binärdateien', () => {
    const paths = ['README.md', 'package.json', 'package-lock.json', 'src/login/LoginPage.tsx', 'src/util.ts', 'node_modules/x/index.js', 'assets/logo.png', 'docs/deep/nested/README.md'];
    const picked = pickRepoFiles(paths, 'Warum schlägt die Login Seite fehl? Siehe util.ts', 5);
    expect(picked).toContain('src/util.ts');
    expect(picked).toContain('src/login/LoginPage.tsx');
    expect(picked).toContain('README.md');
    expect(picked).not.toContain('package-lock.json');
    expect(picked).not.toContain('assets/logo.png');
    expect(treeSummary(paths)).toMatch(/^5 Dateien/);
  });

  it('Rechnen: exakte Ergebnisse ohne KI, Datumsangaben werden nicht gerechnet', () => {
    const results = exactCalculations('Was ist 19 % von 250 und (12 + 8) * 3,5? Termin am 02.12.2026, Version 2.10.0');
    expect(results).toContainEqual({ expression: '19 % von 250', result: '47.5' });
    expect(results).toContainEqual({ expression: '(12 + 8) * 3.5', result: '70' });
    expect(results.some((entry) => entry.expression.includes('02.12'))).toBe(false);
    expect(exactCalculations('sqrt(144) + 2^10')).toContainEqual({ expression: 'sqrt(144) + 2^10', result: '1036' });
  });
});
