import type { IntegrationManifest } from '../../core/integrations/types';
import { BRAND_ICONS } from './brandIcons';
import { Icon } from './icons';

/** Katalog-ID → Simple-Icons-Slug (wo der Name nicht direkt passt). */
const BY_ID: Record<string, string> = {
  bitbucket: 'bitbucket', 'google-drive': 'googledrive', 'home-assistant': 'homeassistant', 'brave-search': 'brave', atlassian: 'atlassian', email: 'gmail',
  git: 'git', memory: 'modelcontextprotocol', time: 'modelcontextprotocol', 'sequential-thinking': 'modelcontextprotocol', everything: 'modelcontextprotocol',
};
/** Ohne freigegebenes Markenzeichen: passendes Symbol aus dem App-Icon-Set. */
const GENERIC: Record<string, string> = {
  filesystem: 'folder', fetch: 'download', webhook: 'link', playwright: 'globe', onedrive: 'cloud', s3: 'cloud', slack: 'chat', teams: 'chat', tavily: 'search',
};
const CATEGORY_ICON: Record<IntegrationManifest['category'], string> = {
  development: 'code', 'cloud-storage': 'cloud', 'design-media': 'image', 'project-management': 'tasks', communication: 'chat', automation: 'repeat', research: 'search', data: 'layers',
};

const normalize = (value: string) => value.toLowerCase().replace(/\.com|\.io|\.ai|\.dev/g, '').replace(/[^a-z0-9]/g, '');

/** Findet ein Markenzeichen auch für Registry- und eigene Server über Name, Herausgeber, Paket oder Domain. */
export function resolveBrand(manifest: Pick<IntegrationManifest, 'id' | 'name' | 'publisher'> & { registryName?: string | null; docsUrl?: string | null }): string | null {
  const direct = BY_ID[manifest.id] ?? (BRAND_ICONS[manifest.id] ? manifest.id : null);
  if (direct && BRAND_ICONS[direct]) return direct;
  const candidates = [manifest.name, manifest.publisher, manifest.registryName ?? '', manifest.docsUrl ? new URL(manifest.docsUrl, 'https://x.invalid').hostname.split('.').slice(-2, -1)[0] ?? '' : ''];
  for (const raw of candidates) {
    const whole = normalize(raw);
    if (whole && BRAND_ICONS[whole]) return whole;
    for (const word of raw.split(/[\s/@._()-]+/)) { const key = normalize(word); if (key.length > 2 && BRAND_ICONS[key]) return key; }
  }
  return null;
}

export function IntegrationLogo({ manifest, size = 22 }: { manifest: IntegrationManifest; size?: number }) {
  const brand = resolveBrand(manifest);
  if (brand) {
    const [title, d] = BRAND_ICONS[brand];
    return <span class="int-icon brand" aria-hidden="true" title={title}><svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d={d} /></svg></span>;
  }
  const generic = GENERIC[manifest.id] ?? (manifest.verification === 'custom' ? null : CATEGORY_ICON[manifest.category]);
  if (generic) return <span class="int-icon brand" aria-hidden="true"><Icon name={generic} size={size} /></span>;
  return <span class="int-icon" aria-hidden="true">{manifest.name.slice(0, 1).toUpperCase()}</span>;
}
