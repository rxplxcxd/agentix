import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { INTEGRATION_CATALOG } from '../../core/integrations/catalog';
import { MODES } from '../../core/modes';
import { navigate, relTime } from '../hooks';
import { chats, composerPreset, effectiveSettings, integrations, runs, secrets } from '../state';
import { Icon } from '../ui/icons';

interface Item { id: string; group: string; icon: string; title: string; hint?: string; keywords?: string; run: () => void }

const PAGES = [
  ['chat', 'Neuer Chat', 'plus', 'chat neu start gespräch'], ['projects', 'Projekte', 'folder', ''], ['agents', 'Agenten', 'agent', ''], ['tasks', 'Aufträge', 'tasks', 'runs aufgaben'],
  ['hub', 'Modelle', 'brain', 'model hub provider'], ['integrations', 'Integrationen', 'blocks', 'mcp store api'], ['tools', 'Tools', 'tool', 'werkzeuge'], ['files', 'Dateien', 'file', ''],
  ['resources', 'Ressourcen', 'gauge', 'limits kontingent quota'], ['automations', 'Automatisierungen', 'repeat', 'zeitplan'], ['setup', 'Einrichtung', 'settings', 'setup worker github'], ['settings', 'Einstellungen', 'settings', 'tresor theme'],
] as const;

const STATUS_DE: Record<string, string> = { running: 'läuft', waiting: 'wartet', ready: 'bereit', paused: 'pausiert', completed: 'fertig', failed: 'fehlgeschlagen', cancelled: 'abgebrochen', pending: 'geplant' };

/** Befehlspalette: Gespräche, Aufträge, Seiten, Vorlagen, Integrationen und Aktionen – per Tastatur oder Touch. */
export function CommandPalette({ open, onClose, onVault }: { open: boolean; onClose: () => void; onVault: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  // Die Palette wird bei jedem Öffnen neu erzeugt – kein Zurücksetzen, damit schnelle Eingaben nicht verloren gehen.
  useEffect(() => { if (open && document.activeElement !== input.current) input.current?.focus(); }, [open]);
  useEffect(() => { if (!open) return; const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }; window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, [open, onClose]);
  const go = (fn: () => void) => () => { fn(); onClose(); };
  const items = useMemo<Item[]>(() => {
    const list: Item[] = [];
    list.push({ id: 'new-agent', group: 'Aktionen', icon: 'agent', title: 'Neuer Agentenauftrag', hint: 'Cloud-Worker', keywords: 'agent auftrag task autonom', run: go(() => { navigate('chat'); composerPreset.value = { text: '', agent: true, modes: ['autonomous'] }; }) });
    list.push({ id: 'welcome', group: 'Aktionen', icon: 'sparkle', title: 'Einführung ansehen', keywords: 'tutorial intro onboarding hilfe', run: go(() => navigate('welcome')) });
    list.push({ id: 'personal', group: 'Aktionen', icon: 'user', title: 'Eigene Anweisungen bearbeiten', keywords: 'personalisierung name anrede stil persönlichkeit prompt', run: go(() => navigate('settings')) });
    list.push({ id: 'new-chat', group: 'Aktionen', icon: 'chat', title: 'Neuer Chat', keywords: 'chat frage gespräch', run: go(() => { navigate('chat'); composerPreset.value = { text: '', agent: false, modes: [] }; }) });
    list.push({ id: 'vault', group: 'Aktionen', icon: secrets.value ? 'unlock' : 'lock', title: secrets.value ? 'Tresor sperren/verwalten' : 'Tresor entsperren', keywords: 'schlüssel passphrase vault', run: go(onVault) });
    list.push({ id: 'add-mcp', group: 'Aktionen', icon: 'link', title: 'Eigenen MCP-Server hinzufügen', keywords: 'mcp server integration import', run: go(() => navigate('integrations')) });
    for (const template of effectiveSettings.value.templates ?? []) list.push({ id: `tpl-${template.id}`, group: 'Vorlagen', icon: 'sparkle', title: template.title, hint: template.agent ? 'Agent' : 'Chat', keywords: template.prompt, run: go(() => { navigate('chat'); composerPreset.value = { text: template.prompt, agent: template.agent, modes: template.modes, projectId: template.projectId }; }) });
    for (const run of runs.value.filter((item) => !item.chatRelay).slice(0, 25)) list.push({ id: `run-${run.id}`, group: 'Aufträge', icon: 'tasks', title: run.title, hint: `${STATUS_DE[run.status] ?? run.status} · ${relTime(run.updatedAt)}`, keywords: run.prompt.slice(0, 200), run: go(() => (run.chatId ? navigate('chat', run.chatId) : navigate('tasks', run.id))) });
    for (const chat of chats.value.filter((item) => !item.archived).slice(0, 40)) list.push({ id: `chat-${chat.id}`, group: 'Gespräche', icon: 'chat', title: chat.title, hint: relTime(chat.lastMessageAt), run: go(() => navigate('chat', chat.id)) });
    for (const [page, title, icon, keywords] of PAGES) list.push({ id: `page-${page}`, group: 'Seiten', icon, title, keywords, run: go(() => navigate(page)) });
    for (const mode of MODES) list.push({ id: `mode-${mode.id}`, group: 'Modi', icon: 'layers', title: `Agent mit „${mode.label}“`, hint: mode.short, keywords: mode.description, run: go(() => { navigate('chat'); composerPreset.value = { text: '', agent: true, modes: [mode.id] }; }) });
    for (const item of integrations.value.filter((entry) => !entry.catalogId)) list.push({ id: `int-own-${item.id}`, group: 'Integrationen', icon: 'link', title: item.manifest.name, hint: 'eigener Server', keywords: `${item.manifest.keywords.join(' ')} ${item.manifest.description}`, run: go(() => navigate('integrations', item.id)) });
    for (const manifest of INTEGRATION_CATALOG) list.push({ id: `int-${manifest.id}`, group: 'Integrationen', icon: 'link', title: manifest.name, hint: manifest.publisher, keywords: manifest.keywords.join(' '), run: go(() => navigate('integrations', manifest.id)) });
    return list;
  }, [open, runs.value, chats.value, secrets.value, effectiveSettings.value.templates, integrations.value]);
  const text = query.trim().toLowerCase();
  const filtered = (text ? items.filter((item) => `${item.title} ${item.hint ?? ''} ${item.keywords ?? ''} ${item.group}`.toLowerCase().includes(text)) : items.filter((item) => ['Aktionen', 'Vorlagen', 'Aufträge', 'Seiten'].includes(item.group))).slice(0, 60);
  useEffect(() => { setActive(0); }, [text]);
  if (!open) return null;
  let lastGroup = '';
  return createPortal(
    <div class="palette-scrim" onClick={onClose}>
      <div class="palette" role="dialog" aria-modal="true" aria-label="Suchen und Befehle" onClick={(event) => event.stopPropagation()}>
        <div class="palette-input"><Icon name="search" size={18} /><input ref={input} value={query} placeholder="Gespräch, Auftrag, Seite, Aktion …" aria-label="Suchen" onInput={(event) => setQuery((event.target as HTMLInputElement).value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setActive((value) => Math.min(filtered.length - 1, value + 1)); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((value) => Math.max(0, value - 1)); }
            else if (event.key === 'Enter') { event.preventDefault(); filtered[active]?.run(); }
            else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
          }} /><kbd>esc</kbd></div>
        <div class="palette-list" role="listbox">
          {filtered.length ? filtered.map((item, index) => {
            const header = item.group !== lastGroup ? <div class="palette-group" key={`g-${item.group}`}>{item.group}</div> : null;
            lastGroup = item.group;
            return [header, <button type="button" role="option" aria-selected={index === active} key={item.id} class={`palette-item ${index === active ? 'active' : ''}`} onMouseEnter={() => setActive(index)} onClick={item.run}><Icon name={item.icon} size={16} /><span class="clamp1">{item.title}</span>{item.hint ? <small class="muted clamp1">{item.hint}</small> : null}</button>];
          }) : <p class="muted pad">Nichts gefunden.</p>}
        </div>
      </div>
    </div>, document.body);
}
