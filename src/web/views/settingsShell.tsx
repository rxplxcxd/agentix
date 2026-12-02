import type { ComponentChildren } from 'preact';
import { navigate, useMedia } from '../hooks';
import { cloud, effectiveSettings, integrations, models, secrets, user } from '../state';
import { Icon } from '../ui/icons';

/**
 * Einstellungs-Hub wie bei großen Plattformen: links die Bereiche (Desktop), auf dem iPhone eine gruppierte Liste mit
 * Unterseiten. Modelle, Werkzeuge, Automatisierungen, Ressourcen und Einrichtung sind eigene Seiten im Hub.
 */
export type SettingsSection = 'general' | 'personal' | 'models' | 'tools' | 'automations' | 'limits' | 'resources' | 'workers' | 'security' | 'setup' | 'extensions';

interface SectionDef { id: SettingsSection; label: string; icon: string; route: [string, string?]; group: string; hint?: () => string | null }

export const SECTIONS: SectionDef[] = [
  { id: 'general', label: 'Allgemein', icon: 'settings', route: ['settings', 'general'], group: 'Konto', hint: () => (user.value?.email ?? 'Lokal') },
  { id: 'personal', label: 'Personalisierung', icon: 'user', route: ['settings', 'personal'], group: 'Konto', hint: () => (effectiveSettings.value.personalization?.assistantName ? `als ${effectiveSettings.value.personalization.assistantName}` : null) },
  { id: 'security', label: 'Sicherheit & Tresor', icon: 'lock', route: ['settings', 'security'], group: 'Konto', hint: () => (secrets.value ? 'entsperrt' : 'gesperrt') },
  { id: 'models', label: 'Modelle', icon: 'brain', route: ['hub'], group: 'KI', hint: () => `${models.value.filter((model) => model.enabled).length} aktiv` },
  { id: 'tools', label: 'Werkzeuge', icon: 'tool', route: ['tools'], group: 'KI' },
  { id: 'automations', label: 'Automatisierungen', icon: 'repeat', route: ['automations'], group: 'KI' },
  { id: 'limits', label: 'Kosten & Limits', icon: 'shield', route: ['settings', 'limits'], group: 'Betrieb', hint: () => (effectiveSettings.value.costPolicy.zeroCostMode ? 'nur kostenlos' : 'Kosten erlaubt') },
  { id: 'resources', label: 'Ressourcen', icon: 'gauge', route: ['resources'], group: 'Betrieb' },
  { id: 'workers', label: 'Worker', icon: 'cloud', route: ['settings', 'workers'], group: 'Betrieb', hint: () => (effectiveSettings.value.github?.installedAt ? 'eingerichtet' : cloud.value ? 'nicht eingerichtet' : null) },
  { id: 'extensions', label: 'Erweiterungen', icon: 'bell', route: ['settings', 'extensions'], group: 'Betrieb', hint: () => { const done = [effectiveSettings.value.push?.serviceAccount, effectiveSettings.value.githubApp?.installedAt].filter(Boolean).length; return `${done}/2 eingerichtet`; } },
  { id: 'setup', label: 'Einrichtung', icon: 'sparkle', route: ['setup'], group: 'Betrieb' },
];
export const SECTION_BY_PAGE: Record<string, SettingsSection> = { hub: 'models', tools: 'tools', automations: 'automations', resources: 'resources', setup: 'setup' };

const groups = () => [...new Set(SECTIONS.map((section) => section.group))];

/** iPhone: Übersicht aller Bereiche als gruppierte Liste. */
export function SettingsHome() {
  return (
    <div class="content narrow settings-home">
      <header class="page-header"><div><h1>Einstellungen</h1></div></header>
      {groups().map((group) => (
        <section class="settings-group" key={group}>
          <h2>{group}</h2>
          <div class="settings-list">{SECTIONS.filter((section) => section.group === group).map((section) => {
            const hint = section.hint?.();
            return <button type="button" key={section.id} class="settings-row" onClick={() => navigate(section.route[0], section.route[1])}><span class="settings-icon"><Icon name={section.icon} size={16} /></span><span class="settings-label">{section.label}</span>{hint ? <small class="clamp1">{hint}</small> : null}<Icon name="chevron" size={15} class="settings-chev" /></button>;
          })}</div>
        </section>
      ))}
      <p class="muted small center">{integrations.value.length ? `${integrations.value.length} Integrationen verbunden · ` : ''}Agentix ist kostenlos und ohne Abo.</p>
    </div>
  );
}

export function SettingsShell({ section, children }: { section: SettingsSection | null; children: ComponentChildren }) {
  const desktop = useMedia('(min-width: 900px)');
  if (!desktop) {
    if (!section) return <>{children}</>;
    const current = SECTIONS.find((item) => item.id === section);
    return (
      <div class="settings-mobile">
        <button type="button" class="settings-back" onClick={() => navigate('settings')}><Icon name="back" size={17} /> Einstellungen{current ? <span class="muted"> · {current.label}</span> : null}</button>
        {children}
      </div>
    );
  }
  return (
    <div class="settings-shell">
      <aside class="settings-nav" aria-label="Einstellungsbereiche">
        <h2>Einstellungen</h2>
        {groups().map((group) => (
          <div class="settings-nav-group" key={group}>
            <div class="side-title">{group}</div>
            {SECTIONS.filter((item) => item.group === group).map((item) => (
              <button type="button" key={item.id} class={`nav-item ${section === item.id ? 'active' : ''}`} aria-current={section === item.id ? 'page' : undefined} onClick={() => navigate(item.route[0], item.route[1])}><Icon name={item.icon} size={17} /><span>{item.label}</span></button>
            ))}
          </div>
        ))}
      </aside>
      <div class="settings-page">{children}</div>
    </div>
  );
}
