import type { CostClass, CostPolicy, ProviderConfig } from './types';
import { modelCostClass, providerTemplate } from './providers/registry';
import { budgetAllows, priceFor } from './budget';

export interface CostDecision {
  allowed: boolean;
  costClass: CostClass;
  reason: string;
  code: 'ok' | 'paid-blocked' | 'confirmation-missing' | 'unknown-cost' | 'provider-disabled' | 'provider-unknown';
}

export function isZeroCost(policy: CostPolicy) {
  return policy.zeroCostMode || policy.policy === 'FREE_ONLY' || !policy.paidServicesAllowed;
}

/**
 * Zentrale Kostenentscheidung. Wird vor JEDEM Modellaufruf durch den Resource Manager ausgewertet.
 * Im Zero-Cost-Modus sind nur lokale Laufzeiten, ausdrücklich kostenlose Modelle und bestätigte Free-Tiers erlaubt.
 */
export function evaluateCost(policy: CostPolicy, provider: Pick<ProviderConfig, 'id' | 'templateId' | 'enabled' | 'freeConfirmed'> | null, model: string, pricing?: { inputPerMTok: number | null; outputPerMTok: number | null } | null): CostDecision {
  if (!provider) return { allowed: false, costClass: 'unknown', reason: 'Provider ist nicht eingerichtet.', code: 'provider-unknown' };
  const template = providerTemplate(provider.templateId);
  if (!template) return { allowed: false, costClass: 'unknown', reason: `Unbekannter Provider-Typ „${provider.templateId}“.`, code: 'provider-unknown' };
  if (template.retired) return { allowed: false, costClass: 'unknown', reason: `${template.label}: Dienst am ${template.retired.at} eingestellt.`, code: 'provider-disabled' };
  if (!provider.enabled) return { allowed: false, costClass: modelCostClass(provider.templateId, model, pricing), reason: `${template.label} ist deaktiviert.`, code: 'provider-disabled' };
  const costClass = modelCostClass(provider.templateId, model, pricing);
  if (!isZeroCost(policy)) {
    if (costClass !== 'paid') return { allowed: true, costClass, reason: 'Kostenpflichtige Dienste sind ausdrücklich erlaubt.', code: 'ok' };
    // Kostenpflichtig nur mit festem Budget, Restbetrag und bekanntem Preis (sonst nicht kontrollierbar).
    const price = priceFor(provider.templateId, model, pricing);
    const budget = budgetAllows({ limitEur: policy.budgetEur ?? null, usdToEur: policy.usdToEur ?? 0.92 }, policy.spentEur ?? 0, price ? 0 : null);
    return budget.allowed ? { allowed: true, costClass, reason: budget.reason, code: 'ok' } : { allowed: false, costClass, reason: budget.reason, code: 'paid-blocked' };
  }
  switch (costClass) {
    case 'local':
      return { allowed: true, costClass, reason: 'Lokale Ausführung ohne API-Kosten.', code: 'ok' };
    case 'free':
      if (template.freeRequiresConfirmation && !provider.freeConfirmed) return { allowed: false, costClass, reason: `Bestätige für ${template.label}, dass keine Zahlungsmethode hinterlegt ist.`, code: 'confirmation-missing' };
      return { allowed: true, costClass, reason: 'Als kostenlos gekennzeichnetes Modell.', code: 'ok' };
    case 'free-tier':
      if (!provider.freeConfirmed) return { allowed: false, costClass, reason: `${template.label} ist nur kostenlos, solange keine Zahlungsmethode/kein Paid-Opt-in aktiv ist. Bitte in der Einrichtung bestätigen.`, code: 'confirmation-missing' };
      return { allowed: true, costClass, reason: 'Bestätigter kostenloser Tarif.', code: 'ok' };
    case 'unknown':
      if (!provider.freeConfirmed) return { allowed: false, costClass, reason: 'Kosten dieses Endpunkts sind unbekannt. Im Zero-Cost-Modus blockiert, bis du bestätigst, dass er kostenlos ist.', code: 'unknown-cost' };
      return { allowed: true, costClass, reason: 'Vom Nutzer als kostenlos bestätigter Endpunkt.', code: 'ok' };
    case 'paid':
    default:
      return { allowed: false, costClass, reason: `${model} bei ${template.label} ist kostenpflichtig und im Zero-Cost-Modus blockiert.`, code: 'paid-blocked' };
  }
}

/** Ein automatischer Ersatz darf nie kostenpflichtig sein, solange automaticPaidFallback=false. */
export function fallbackAllowed(policy: CostPolicy, decision: CostDecision) {
  if (!decision.allowed) return false;
  // Kostenpflichtige Modelle nie automatisch; vom Nutzer als kostenlos bestätigte Endpunkte (unknown → bestätigt) sind erlaubt.
  if (decision.costClass === 'paid') return policy.automaticPaidFallback && !isZeroCost(policy);
  return true;
}
