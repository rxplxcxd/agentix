import type { ComponentChildren, JSX } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { DataQuality, TaskStatus } from '../../core/types';
import { QUALITY_LABEL } from '../../core/resources/model';
import { STATUS_LABEL } from '../../core/tasks';
import { Icon } from './icons';

export function Button({ children, variant = 'secondary', size = 'md', icon, loading, ...rest }: JSX.HTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; size?: 'sm' | 'md'; icon?: string; loading?: boolean; disabled?: boolean; type?: 'button' | 'submit' }) {
  return (
    <button type="button" {...rest} class={`btn btn-${variant} btn-${size} ${rest.class ?? ''}`} disabled={rest.disabled || loading} aria-busy={loading ? 'true' : undefined}>
      {loading ? <span class="spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === 'sm' ? 15 : 17} /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function IconButton({ icon, label, ...rest }: JSX.HTMLAttributes<HTMLButtonElement> & { icon: string; label: string; disabled?: boolean }) {
  return <button type="button" {...rest} class={`icon-btn ${rest.class ?? ''}`} aria-label={label} title={label}><Icon name={icon} size={19} /></button>;
}

export function Pill({ children, tone = 'neutral', dot }: { children: ComponentChildren; tone?: 'neutral' | 'green' | 'amber' | 'red' | 'blue' | 'violet'; dot?: boolean }) {
  return <span class={`pill pill-${tone}`}>{dot ? <i class="pill-dot" /> : null}{children}</span>;
}

const STATUS_TONE: Record<TaskStatus, 'neutral' | 'green' | 'amber' | 'red' | 'blue'> = { pending: 'neutral', ready: 'blue', running: 'green', waiting: 'amber', paused: 'amber', failed: 'red', completed: 'green', cancelled: 'neutral' };
export function StatusPill({ status }: { status: TaskStatus }) {
  return <span class={`pill pill-${STATUS_TONE[status]} status-${status}`}><i class="pill-dot" />{STATUS_LABEL[status]}</span>;
}

export function QualityBadge({ quality }: { quality: DataQuality }) {
  const tone = quality === 'PROVIDER_CONFIRMED' ? 'green' : quality === 'DIRECTLY_MEASURED' ? 'blue' : quality === 'LOCALLY_ESTIMATED' ? 'amber' : 'neutral';
  return <span class={`quality quality-${tone}`} title={quality}>{QUALITY_LABEL[quality]}</span>;
}

/** Fortschrittsbalken ausschließlich für echte Werte; ohne Wert wird nichts vorgetäuscht. */
export function Meter({ ratio, tone, label }: { ratio: number | null; tone?: 'ok' | 'warn' | 'critical'; label?: string }) {
  if (ratio == null) return <div class="meter meter-unknown" role="img" aria-label={`${label ?? 'Wert'}: unbekannt`}><span>unbekannt</span></div>;
  const value = Math.max(0, Math.min(1, ratio));
  const computed = tone ?? (value >= 0.9 ? 'critical' : value >= 0.8 ? 'warn' : 'ok');
  return <div class={`meter meter-${computed}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label={label}><i style={{ width: `${value * 100}%` }} /></div>;
}

export function Empty({ icon, title, children, action }: { icon: string; title: string; children?: ComponentChildren; action?: ComponentChildren }) {
  return <div class="empty"><div class="empty-icon"><Icon name={icon} size={26} /></div><h3>{title}</h3>{children ? <p>{children}</p> : null}{action}</div>;
}

export function PageHeader({ eyebrow, title, children, actions }: { eyebrow?: string; title: string; children?: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <header class="page-header">
      <div>{eyebrow ? <div class="eyebrow">{eyebrow}</div> : null}<h1>{title}</h1>{children ? <p class="lede">{children}</p> : null}</div>
      {actions ? <div class="page-actions">{actions}</div> : null}
    </header>
  );
}

export function Card({ children, class: className, title, actions }: { children: ComponentChildren; class?: string; title?: ComponentChildren; actions?: ComponentChildren }) {
  return <section class={`card ${className ?? ''}`}>{title || actions ? <div class="card-head"><h2>{title}</h2>{actions}</div> : null}{children}</section>;
}

export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; description?: string; disabled?: boolean }) {
  return (
    <label class={`toggle-row ${disabled ? 'disabled' : ''}`}>
      <span class="toggle-text"><strong>{label}</strong>{description ? <small>{description}</small> : null}</span>
      <span class="switch"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(event) => onChange((event.target as HTMLInputElement).checked)} /><i /></span>
    </label>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ComponentChildren; children: ComponentChildren }) {
  return <label class="field"><span class="field-label">{label}</span>{children}{hint ? <span class="field-hint">{hint}</span> : null}</label>;
}

export function Tabs<T extends string>({ tabs, value, onChange, compact }: { tabs: Array<{ id: T; label: string; count?: number | null; icon?: string }>; value: T; onChange: (id: T) => void; compact?: boolean }) {
  return (
    <div class={`tabs ${compact ? 'tabs-compact' : ''}`} role="tablist">
      {tabs.map((tab) => (
        <button type="button" key={tab.id} role="tab" aria-selected={tab.id === value} class={`tab ${tab.id === value ? 'active' : ''}`} onClick={() => onChange(tab.id)}>
          {tab.icon ? <Icon name={tab.icon} size={15} /> : null}<span>{tab.label}</span>{tab.count ? <small>{tab.count}</small> : null}
        </button>
      ))}
    </div>
  );
}

/** Animierte, barrierefreie Auf-/Zuklappgruppe (grid-template-rows-Technik, ohne Layout-Sprünge). */
export function Collapse({ open, children }: { open: boolean; children: ComponentChildren }) {
  return <div class={`collapse ${open ? 'open' : ''}`} aria-hidden={!open}><div class="collapse-inner">{open ? children : null}</div></div>;
}

/** Bottom Sheet (Mobil) bzw. zentrierter Dialog (Desktop). */
export function Sheet({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    setTimeout(() => ref.current?.querySelector<HTMLElement>('input, textarea, button:not(.sheet-close)')?.focus(), 60);
    return () => { document.removeEventListener('keydown', onKey); previous?.focus?.(); };
  }, [open]);
  if (!open) return null;
  // Portal: verschachtelte Sheets (z. B. Datei-Diff im Arbeitsbereich) beziehen sich immer auf das Fenster.
  return createPortal(
    <div class="sheet-layer" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={ref} class={`sheet ${wide ? 'sheet-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div class="sheet-grabber" aria-hidden="true" />
        <div class="sheet-head"><h2>{title}</h2><IconButton class="sheet-close" icon="close" label="Schließen" onClick={onClose} /></div>
        <div class="sheet-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Bestätigungsdialog statt window.confirm. */
export function useConfirm() {
  const [state, setState] = useState<{ title: string; text: string; confirm: string; danger?: boolean; resolve: (value: boolean) => void } | null>(null);
  const ask = (title: string, text: string, confirm = 'Bestätigen', danger = false) => new Promise<boolean>((resolve) => setState({ title, text, confirm, danger, resolve }));
  const dialog = state ? (
    <Sheet open title={state.title} onClose={() => { state.resolve(false); setState(null); }}>
      <p class="muted">{state.text}</p>
      <div class="sheet-actions"><Button onClick={() => { state.resolve(false); setState(null); }}>Abbrechen</Button><Button variant={state.danger ? 'danger' : 'primary'} onClick={() => { state.resolve(true); setState(null); }}>{state.confirm}</Button></div>
    </Sheet>
  ) : null;
  return { ask, dialog };
}

/** Einfache virtuelle Liste für lange Listen mit fester Zeilenhöhe. */
export function VirtualList<T>({ items, rowHeight, render, height = 560, overscan = 8 }: { items: T[]; rowHeight: number; render: (item: T, index: number) => ComponentChildren; height?: number; overscan?: number }) {
  const [scrollTop, setScrollTop] = useState(0);
  if (items.length < 80) return <div class="vlist-plain">{items.map((item, index) => render(item, index))}</div>;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(items.length, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  return (
    <div class="vlist" style={{ height: `${height}px` }} onScroll={(event) => setScrollTop((event.target as HTMLElement).scrollTop)}>
      <div style={{ height: `${items.length * rowHeight}px`, position: 'relative' }}>
        <div style={{ transform: `translateY(${start * rowHeight}px)` }}>{items.slice(start, end).map((item, index) => render(item, start + index))}</div>
      </div>
    </div>
  );
}

/**
 * Kontextmenü/Popover: öffnet sich am Auslöser (oben oder unten), schließt bei Klick außerhalb, Escape oder Auswahl.
 * Tastatur: Pfeiltasten wandern durch die Einträge.
 */
export function Menu({ trigger, children, placement = 'bottom-start', label, class: className }: { trigger: (props: { open: boolean; toggle: () => void }) => ComponentChildren; children: (close: () => void) => ComponentChildren; placement?: 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end'; label: string; class?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); return; }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const items = [...(ref.current?.querySelectorAll<HTMLElement>('.menu-item:not([disabled])') ?? [])];
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLElement);
      items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    };
    document.addEventListener('pointerdown', onDown, true); document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); };
  }, [open]);
  return (
    <div class={`menu-wrap ${className ?? ''}`} ref={ref}>
      {trigger({ open, toggle: () => setOpen(!open) })}
      {open ? <div class={`menu menu-${placement}`} role="menu" aria-label={label}>{children(() => setOpen(false))}</div> : null}
    </div>
  );
}

export function MenuItem({ icon, children, onSelect, danger, hint, disabled }: { icon?: string; children: ComponentChildren; onSelect: () => void; danger?: boolean; hint?: ComponentChildren; disabled?: boolean }) {
  return <button type="button" role="menuitem" class={`menu-item ${danger ? 'danger' : ''}`} disabled={disabled} onClick={onSelect}>{icon ? <Icon name={icon} size={16} /> : null}<span>{children}</span>{hint ? <small>{hint}</small> : null}</button>;
}
