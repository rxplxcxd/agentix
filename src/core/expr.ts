/**
 * Sicherer Formel-Auswerter für interaktive Rechner im Chat. Kein eval, keine Eigenschaftszugriffe, keine Zuweisungen:
 * nur Zahlen, Variablen, + − × ÷ ^ %, Klammern, Vergleich in if(), und eine feste Funktionsliste.
 */
const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  min: Math.min, max: Math.max, abs: Math.abs, round: (value, digits = 0) => { const factor = 10 ** digits; return Math.round(value * factor) / factor; },
  floor: Math.floor, ceil: Math.ceil, sqrt: Math.sqrt, pow: Math.pow, log: Math.log, log10: Math.log10, exp: Math.exp,
  if: (condition, a, b) => (condition ? a : b), clamp: (value, low, high) => Math.min(high, Math.max(low, value)),
  // Endwert einer regelmäßigen Sparrate: Rate je Periode, Zins je Periode (z. B. 0.005), Anzahl Perioden, Startkapital.
  fv: (rate, interest, periods, start = 0) => (interest === 0 ? start + rate * periods : start * (1 + interest) ** periods + rate * (((1 + interest) ** periods - 1) / interest)),
};

type Token = { type: 'num'; value: number } | { type: 'id'; value: string } | { type: 'op'; value: string };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) { index += 1; continue; }
    const number = /^(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?/i.exec(source.slice(index));
    if (number) { tokens.push({ type: 'num', value: Number(number[0]) }); index += number[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (id) { tokens.push({ type: 'id', value: id[0] }); index += id[0].length; continue; }
    const op = /^(<=|>=|==|!=|&&|\|\||[-+*/^%(),<>!])/.exec(source.slice(index));
    if (op) { tokens.push({ type: 'op', value: op[0] }); index += op[0].length; continue; }
    throw new Error(`Unerlaubtes Zeichen „${char}“`);
  }
  return tokens;
}

export function evaluate(source: string, variables: Record<string, number>): number {
  if (source.length > 500) throw new Error('Formel zu lang');
  const tokens = tokenize(source);
  let position = 0;
  const peek = () => tokens[position];
  const take = (value?: string) => { const token = tokens[position]; if (!token || (value && token.value !== value)) throw new Error(`Erwartet ${value ?? 'Ausdruck'}`); position += 1; return token; };
  const binary = (next: () => number, ops: Record<string, (a: number, b: number) => number>) => () => {
    let left = next();
    while (peek()?.type === 'op' && ops[peek()!.value as string]) { const op = take().value as string; left = ops[op](left, next()); }
    return left;
  };
  let depth = 0;
  const primary = (): number => {
    const token = take();
    if (token.type === 'num') return token.value;
    if (token.type === 'id') {
      if (peek()?.value === '(') {
        const fn = Object.hasOwn(FUNCTIONS, token.value) ? FUNCTIONS[token.value] : null; if (!fn) throw new Error(`Unbekannte Funktion ${token.value}`);
        take('('); const args: number[] = [];
        if (peek()?.value !== ')') { args.push(or()); while (peek()?.value === ',') { take(','); args.push(or()); } }
        take(')'); return fn(...args);
      }
      if (!Object.hasOwn(variables, token.value) || typeof variables[token.value] !== 'number') throw new Error(`Unbekannte Größe ${token.value}`);
      return variables[token.value];
    }
    if (token.value === '(') { if (++depth > 40) throw new Error('Zu tief verschachtelt'); const value = or(); take(')'); depth -= 1; return value; }
    if (token.value === '-') return -power();
    if (token.value === '+') return power();
    if (token.value === '!') return power() ? 0 : 1;
    throw new Error(`Unerwartet „${token.value}“`);
  };
  const power = (): number => { const base = primary(); if (peek()?.value === '^') { take('^'); return base ** unary(); } return base; };
  const unary = (): number => power();
  const product = binary(unary, { '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b });
  const sum = binary(product, { '+': (a, b) => a + b, '-': (a, b) => a - b });
  const compare = binary(sum, { '<': (a, b) => Number(a < b), '>': (a, b) => Number(a > b), '<=': (a, b) => Number(a <= b), '>=': (a, b) => Number(a >= b), '==': (a, b) => Number(a === b), '!=': (a, b) => Number(a !== b) });
  const and = binary(compare, { '&&': (a, b) => Number(Boolean(a) && Boolean(b)) });
  const or = binary(and, { '||': (a, b) => Number(Boolean(a) || Boolean(b)) });
  const result = or();
  if (position < tokens.length) throw new Error(`Unerwartet „${tokens[position].value}“`);
  return result;
}
