import type { Availability } from '../../core/resources/availability';
import { Meter } from './primitives';

/** Getrennte Limits mit Quelle und Herkunft der Reset-Zeit. */
export function AvailabilityView({ availability }: { availability: Availability }) {
  return (
    <div class={`availability state-${availability.state}`}>
      <div class="availability-head"><span class={`avail-dot ${availability.state}`} /><span>{availability.headline}</span></div>
      {availability.lines.map((line) => (
        <div class={`limit-line ${line.state}`} key={line.id} title={line.source}>
          <span class="limit-label">{line.label}</span>
          <strong>{line.value}</strong>
          {line.free != null && line.kind !== 'request-size' ? <Meter ratio={1 - line.free} /> : null}
          {line.reset ? <small class="muted">{line.reset.text} · {line.reset.origin}</small> : null}
          <small class="muted limit-source">{line.source}</small>
        </div>
      ))}
      {!availability.lines.length ? <p class="muted small">Für dieses Modell liegen noch keine Kontingentdaten vor (unbekannt).</p> : null}
    </div>
  );
}

