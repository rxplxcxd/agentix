import { describe, expect, it } from 'vitest';
import { geminiSchema } from '../../src/core/providers/chat';
import { TOOL_SPECS } from '../../src/core/tools/spec';

describe('Gemini-Schema', () => {
  it('behält Parameter, die wie Schlüsselwörter heißen (pattern, default)', () => {
    const out = geminiSchema({ type: 'object', properties: { pattern: { type: 'string', pattern: '^a' }, default: { type: 'string', default: 'x' } }, required: ['pattern'], additionalProperties: false }) as Record<string, any>;
    expect(Object.keys(out.properties)).toEqual(['pattern', 'default']);
    expect(out.required).toEqual(['pattern']);
    expect(out.properties.pattern.pattern).toBeUndefined();
    expect(out.additionalProperties).toBeUndefined();
  });
  it('jedes Werkzeug: required nennt nur vorhandene Eigenschaften', () => {
    const walk = (schema: any, name: string) => {
      if (!schema || typeof schema !== 'object') return;
      for (const field of schema.required ?? []) expect(schema.properties?.[field], `${name}: ${field}`).toBeDefined();
      for (const child of Object.values(schema.properties ?? {})) walk(child, name);
      if (schema.items) walk(schema.items, name);
    };
    for (const spec of TOOL_SPECS) walk(geminiSchema(spec.parameters), spec.name);
  });
  it('wandelt Typlisten mit null in nullable um und entfernt ungültige required-Einträge', () => {
    const out = geminiSchema({ type: 'object', properties: { a: { type: ['string', 'null'] } }, required: ['a', 'b'] }) as Record<string, any>;
    expect(out.properties.a).toEqual({ type: 'string', nullable: true });
    expect(out.required).toEqual(['a']);
  });
});
