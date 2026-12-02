import { describe, expect, it } from 'vitest';
import { PROVIDER_ACCESS } from '../../src/core/providers/library';
import { PROVIDER_TEMPLATES } from '../../src/core/providers/registry';

describe('Anbieterbibliothek', () => {
  it('jeder Anbieter hat Zugangsangaben mit Prüfdatum; kostenpflichtige sind nie als ohne Karte markiert', () => {
    for (const template of PROVIDER_TEMPLATES) {
      const info = PROVIDER_ACCESS[template.id];
      expect(info, template.id).toBeTruthy();
      expect(info.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // Umgekehrte Richtung gilt nicht: OpenRouter und Z.ai sind als Anbieter kostenpflichtig, einzelne Modelle aber gratis.
      if (info.access === 'paid') expect(template.defaultCostClass, template.id).toBe('paid');
      if (info.access === 'paid') expect(info.creditCard).toBe('yes');
    }
  });
  it('neu beobachtete Anbieter verlangen die Kosten-Bestätigung und sind als unbestätigt gekennzeichnet', () => {
    for (const id of ['pollinations', 'siliconflow']) {
      const template = PROVIDER_TEMPLATES.find((item) => item.id === id)!;
      expect(template.freeRequiresConfirmation).toBe(true);
      expect(template.defaultCostClass).toBe('unknown');
      expect(PROVIDER_ACCESS[id].confidence).not.toBe('official');
    }
  });
});
