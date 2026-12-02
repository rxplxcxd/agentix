/** Fähigkeiten im Eingabefeld: @-Menü, aktive Chips, Liste im „+“-Blatt. Alles aus der zentralen Registry. */
import { allCapabilities, capabilityById, capabilityMissing, integrationCapabilities, registerDynamicCapabilities, searchCapabilities, type CapabilityContext, type CapabilityDefinition, type CapabilityTier } from '../../core/capabilities';
import { cloud, effectiveSettings, integrations, secrets } from '../state';
import { Icon } from '../ui/icons';

export const TIER_LABEL: Record<CapabilityTier, string> = { chat: 'Im Chat', assisted: 'Chat · Agent bei Bedarf', agent: 'Agent' };
const TIER_SHORT: Record<CapabilityTier, string> = { chat: 'Chat', assisted: 'Chat+', agent: 'Agent' };

export function capabilityEnv(): CapabilityContext {
  return { cloud: cloud.value, worker: Boolean(effectiveSettings.value.github?.installedAt || effectiveSettings.value.workerTarget === 'own'), github: Boolean(secrets.value?.GITHUB_PAT || effectiveSettings.value.github) };
}

/** Registry inkl. installierter Integrationen (und für Planung registriert). */
export function useCapabilityList(): CapabilityDefinition[] {
  const extra = integrationCapabilities(integrations.value);
  registerDynamicCapabilities(extra);
  return allCapabilities(extra);
}

export function MentionMenu({ query, index, onPick, onHover, list }: { query: string; index: number; onPick: (item: CapabilityDefinition) => void; onHover: (index: number) => void; list: CapabilityDefinition[] }) {
  const items = searchCapabilities(query, list).slice(0, 12);
  const env = capabilityEnv();
  if (!items.length) return <div class="mention-menu" role="listbox" aria-label="Fähigkeiten"><p class="muted small mention-empty">Keine Fähigkeit „@{query}“.</p></div>;
  return (
    <div class="mention-menu" role="listbox" aria-label="Fähigkeiten" id="mention-menu">
      {items.map((item, position) => {
        const missing = capabilityMissing(item, env);
        return (
          <button type="button" role="option" id={`mention-${item.id}`} aria-selected={position === index % items.length} key={item.id} class={`mention-item ${position === index % items.length ? 'active' : ''} ${missing ? 'is-off' : ''}`}
            onPointerDown={(event) => event.preventDefault()} onMouseEnter={() => onHover(position)} onClick={() => onPick(item)}>
            <Icon name={item.icon} size={16} />
            <span class="mention-text"><strong>@{item.mention}</strong><small class="clamp1">{missing ?? item.description}</small></span>
            <span class={`tier tier-${item.tier}`}><span class="tier-long">{TIER_LABEL[item.tier]}</span><span class="tier-short">{TIER_SHORT[item.tier]}</span></span>
          </button>
        );
      })}
    </div>
  );
}

export const mentionCount = (query: string, list: CapabilityDefinition[]) => Math.min(12, searchCapabilities(query, list).length);
export const mentionPick = (query: string, index: number, list: CapabilityDefinition[]) => { const items = searchCapabilities(query, list).slice(0, 12); return items.length ? items[index % items.length] : null; };

export function CapabilityChips({ selected, attachments, onRemove, onRemoveFile }: { selected: string[]; attachments: Array<{ name: string }>; onRemove: (id: string) => void; onRemoveFile: (name: string) => void }) {
  if (!selected.length && !attachments.length) return null;
  return (
    <div class="composer-chips">
      {selected.map((id) => { const item = capabilityById(id); if (!item) return null; return <button type="button" key={id} class={`chip active cap-chip tier-${item.tier}`} onClick={() => onRemove(id)} aria-label={`${item.label} entfernen`} title={`${item.label} – ${TIER_LABEL[item.tier]}. Antippen zum Entfernen.`}><Icon name={item.icon} size={12} />{item.label}<Icon name="close" size={11} /></button>; })}
      {attachments.map((file) => <button type="button" key={file.name} class="chip cap-chip" onClick={() => onRemoveFile(file.name)} aria-label={`${file.name} entfernen`}><Icon name="file" size={12} /><span class="clamp1">{file.name}</span><Icon name="close" size={11} /></button>)}
    </div>
  );
}

export function CapabilityList({ selected, onToggle, list }: { selected: string[]; onToggle: (item: CapabilityDefinition) => void; list: CapabilityDefinition[] }) {
  const env = capabilityEnv();
  const groups: Array<{ tier: CapabilityTier; title: string; hint: string }> = [
    { tier: 'chat', title: 'Direkt im Chat', hint: 'Läuft mit deinem gewählten Modell – auch mit Modellen ohne Werkzeuge.' },
    { tier: 'assisted', title: 'Im Chat, bei Bedarf Agent', hint: 'Einfache Fragen im Chat; für Änderungen oder Dateien startet Agentix den Agentenmodus.' },
    { tier: 'agent', title: 'Agent (Cloud-Worker)', hint: 'Braucht autonome Werkzeugausführung – der Agentenmodus wird automatisch aktiviert.' },
  ];
  return (
    <div class="cap-list">
      {groups.map((group) => {
        const items = list.filter((item) => item.tier === group.tier);
        if (!items.length) return null;
        return (
          <section key={group.tier}>
            <h3>{group.title}</h3><p class="muted small">{group.hint}</p>
            <div class="mode-list">
              {items.map((item) => {
                const active = selected.includes(item.id); const missing = capabilityMissing(item, env);
                return (
                  <button type="button" key={item.id} class={`mode-item cap-item ${active ? 'active' : ''} ${missing ? 'is-off' : ''}`} aria-pressed={active} onClick={() => onToggle(item)}>
                    <span class="cap-head"><Icon name={item.icon} size={15} /><strong>{item.label}</strong><code>@{item.mention}</code></span>
                    <small>{item.description}</small>
                    {missing ? <span class="muted small">{missing}</span> : null}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
