/**
 * Entwickler- und Dokumentwerkzeuge: PDF, Datenbanken, .NET, Godot, Unity – plus Abhängigkeitsprüfung.
 * Grundsätze: erkennen statt annehmen, Installation nur geprüft (deps.ts), lesend als Standard, Schreiben auf Datenbanken
 * nur mit Freigabe, keine Zugangsdaten in Ausgaben, ehrliche Grenzen (Unity ohne Editor/Lizenz).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { truncate } from '../../src/core/util';
import { checkDependencies, describeDeps, ensureDependency, GODOT_VERSION, type DepName } from '../deps';
import { relativeTo, resolveInside, runProcess, which } from '../sandbox';
import { num, ok, str, strList, type ToolContext, type ToolImplementation } from './context';

const log = (ctx: ToolContext, tool: string) => (line: string) => ctx.events.emit({ kind: 'tool', agentId: ctx.agentId, taskId: ctx.taskId, tool, status: 'info', title: line });
async function need(ctx: ToolContext, tool: string, dep: DepName) {
  const status = await ensureDependency(dep, ctx.cacheDir, log(ctx, tool));
  if (status.missing) throw new Error(`${dep} nicht verfügbar: ${status.missing}`);
  return status;
}
async function helper(ctx: ToolContext, name: string, source: string) {
  const file = path.join(ctx.cacheDir, 'helpers', name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, source);
  return file;
}
async function python(ctx: ToolContext, script: string, payload: Record<string, unknown>, timeoutMs = 180_000) {
  const result = await ctx.runAs('python3', [script, JSON.stringify(payload)], { cwd: ctx.workspace, timeoutMs, env: { PYTHONUSERBASE: path.join(process.env.HOME ?? ctx.cacheDir, '.local'), PYTHONIOENCODING: 'utf-8' } });
  const line = result.stdout.trim().split('\n').at(-1) ?? '';
  let data: Record<string, unknown>;
  try { data = JSON.parse(line); } catch { throw new Error(`Helfer lieferte keine gültige Antwort: ${truncate(result.stderr || result.stdout, 600)}`); }
  if (data.error) throw new Error(String(data.error));
  return data;
}

// ── PDF ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const PDF_PY = String.raw`
import json, sys, os
args = json.loads(sys.argv[1]); action = args['action']
def out(**kw): print(json.dumps(kw, ensure_ascii=False)); sys.exit(0)
if action == 'create':
    # Minimaler, gültiger PDF-Schreiber (Helvetica, WinAnsi), mehrseitig, ohne Zusatzpakete.
    text = args.get('text', ''); W, H, M, size, lead = 595, 842, 56, 11, 15
    import textwrap
    lines = []
    for para in text.replace('\r', '').split('\n'):
        lines += textwrap.wrap(para, 92) or ['']
    per = int((H - 2 * M) / lead); pages = [lines[i:i + per] for i in range(0, max(len(lines), 1), per)] or [[]]
    esc = lambda s: s.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')
    objs = ['<< /Type /Catalog /Pages 2 0 R >>', None, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>']
    kids = []
    for page in pages:
        body = 'BT /F1 %d Tf %d TL %d %d Td ' % (size, lead, M, H - M) + ' '.join('(%s) Tj T*' % esc(l) for l in page) + ' ET'
        data = body.encode('cp1252', 'replace')
        objs.append('<< /Length %d >>\nstream\n' % len(data) + data.decode('latin-1') + '\nendstream')
        objs.append('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 %d %d] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>' % (W, H, len(objs)))
        kids.append('%d 0 R' % len(objs))
    objs[1] = '<< /Type /Pages /Kids [%s] /Count %d >>' % (' '.join(kids), len(kids))
    buf = b'%PDF-1.4\n'; offs = []
    for i, o in enumerate(objs, 1):
        offs.append(len(buf)); buf += ('%d 0 obj\n' % i).encode() + o.encode('latin-1') + b'\nendobj\n'
    x = len(buf); buf += ('xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1)).encode() + b''.join(('%010d 00000 n \n' % o).encode() for o in offs)
    buf += ('trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objs) + 1, x)).encode()
    open(args['output'], 'wb').write(buf)
try:
    from pypdf import PdfReader, PdfWriter
except ImportError:
    if action == 'create':
        # Ohne pypdf: eigene Prüfung der erzeugten Datei (Kopf, Seitenobjekte, Abschluss).
        raw = open(args['output'], 'rb').read()
        if not (raw.startswith(b'%PDF-') and raw.rstrip().endswith(b'%%EOF')): out(error='Erzeugte PDF-Datei ist unvollständig.')
        out(pages=raw.count(b'/Type /Page '), output=args['output'])
    out(error='Python-Paket pypdf fehlt.')
def reader(p):
    r = PdfReader(p)
    if r.is_encrypted and not r.decrypt(args.get('password') or ''):
        out(error='PDF ist verschlüsselt – Passwort nötig (Parameter password).')
    return r
def sel(spec, n):
    if not spec: return list(range(n))
    res = []
    for part in str(spec).replace(' ', '').split(','):
        a, _, b = part.partition('-'); a = int(a); b = int(b) if b else a
        if a < 1 or b > n or a > b: out(error='Seitenangabe %s außerhalb 1–%d.' % (part, n))
        res += list(range(a - 1, b))
    return res
def save(w, p):
    with open(p, 'wb') as f: w.write(f)
    r = PdfReader(p); return len(r.pages)
if action == 'create':
    out(pages=len(PdfReader(args['output']).pages), output=args['output'])
if action == 'info':
    r = reader(args['input']); fields = r.get_fields() or {}
    first = (r.pages[0].extract_text() or '') if r.pages else ''
    out(pages=len(r.pages), encrypted=r.is_encrypted, metadata={k: str(v) for k, v in (r.metadata or {}).items()}, formFields=len(fields), sizes=[[round(float(p.mediabox.width)), round(float(p.mediabox.height))] for p in r.pages[:5]], textLayer=len(first.strip()) > 20)
if action == 'text':
    r = reader(args['input']); idx = sel(args.get('pages'), len(r.pages)); cap = int(args.get('maxChars', 60000)); parts = []
    for i in idx:
        parts.append('--- Seite %d ---\n%s' % (i + 1, r.pages[i].extract_text() or ''))
        if sum(len(p) for p in parts) > cap: break
    out(text='\n'.join(parts)[:cap], pages=len(r.pages), empty=all(len(p.split('\n', 1)[-1].strip()) == 0 for p in parts))
if action == 'merge':
    w = PdfWriter()
    for p in args['inputs']: w.append(reader(p))
    out(pages=save(w, args['output']), output=args['output'])
if action in ('extract', 'remove', 'rotate', 'reorder'):
    r = reader(args['input']); n = len(r.pages); w = PdfWriter()
    if action == 'extract': order = sel(args.get('pages'), n)
    elif action == 'remove': drop = set(sel(args.get('pages'), n)); order = [i for i in range(n) if i not in drop]
    elif action == 'reorder':
        order = [int(x) - 1 for x in args.get('order', [])]
        if sorted(order) != list(range(n)): out(error='Reihenfolge muss jede Seite 1–%d genau einmal enthalten.' % n)
    else: order = list(range(n))
    if not order: out(error='Ergebnis hätte keine Seiten.')
    rot = set(sel(args.get('pages'), n)) if action == 'rotate' else set()
    for i in order:
        page = r.pages[i]
        if i in rot: page.rotate(int(args.get('degrees', 90)))
        w.add_page(page)
    out(pages=save(w, args['output']), output=args['output'])
if action == 'split':
    r = reader(args['input']); os.makedirs(args['outdir'], exist_ok=True); files = []
    for i, page in enumerate(r.pages):
        w = PdfWriter(); w.add_page(page); p = os.path.join(args['outdir'], 'seite-%03d.pdf' % (i + 1)); save(w, p); files.append(p)
    out(files=files, pages=len(files))
if action == 'form_fields':
    r = reader(args['input']); fields = r.get_fields() or {}
    out(fields=[{'name': k, 'type': str(v.get('/FT', '')), 'value': str(v.get('/V', '')), 'options': [str(o) for o in (v.get('/_States_', []) or v.get('/Opt', []) or [])]} for k, v in fields.items()])
if action == 'form_fill':
    r = reader(args['input']); w = PdfWriter(); w.append(r); values = args.get('values', {})
    known = set((r.get_fields() or {}).keys()); unknown = [k for k in values if k not in known]
    if unknown: out(error='Unbekannte Formularfelder: %s' % ', '.join(unknown))
    for page in w.pages: w.update_page_form_field_values(page, values, auto_regenerate=False)
    w.set_need_appearances_writer(True)
    pages = save(w, args['output']); check = PdfReader(args['output']).get_fields() or {}
    out(pages=pages, output=args['output'], filled={k: str(check.get(k, {}).get('/V', '')) for k in values})
out(error='Unbekannte Aktion %s' % action)
`;

const pdfTool: ToolImplementation = {
  name: 'pdf_tool', permission: 'write', available: (caps) => (caps.python ? null : 'Python 3 nicht verfügbar'),
  async run(args, ctx) {
    const action = str(args, 'action', { max: 20 });
    const script = await helper(ctx, 'agentix_pdf.py', PDF_PY);
    const inside = async (key: string, mustExist = true) => resolveInside(ctx.workspace, str(args, key, { max: 500 }), { mustExist });
    if (action !== 'create') await need(ctx, 'pdf_tool', 'pypdf');
    const payload: Record<string, unknown> = { action, password: typeof args.password === 'string' ? args.password : undefined };
    if (['info', 'text', 'extract', 'remove', 'rotate', 'reorder', 'split', 'form_fields', 'form_fill', 'render'].includes(action)) payload.input = await inside('input');
    if (['merge', 'extract', 'remove', 'rotate', 'reorder', 'form_fill', 'create'].includes(action)) { const rel = str(args, 'output', { max: 500 }); ctx.assertWritable(rel); payload.output = await resolveInside(ctx.workspace, rel); }
    if (action === 'merge') payload.inputs = await Promise.all(strList(args, 'inputs').map((rel) => resolveInside(ctx.workspace, rel, { mustExist: true })));
    if (action === 'split') payload.outdir = await resolveInside(ctx.workspace, str(args, 'outdir', { max: 500 }));
    if (action === 'create') payload.text = str(args, 'text', { max: 500_000 });
    if (args.pages != null) payload.pages = String(args.pages);
    if (Array.isArray(args.order)) payload.order = args.order;
    if (args.degrees != null) payload.degrees = num(args, 'degrees', 90, -270, 270);
    if (args.values && typeof args.values === 'object') payload.values = args.values;
    if (action === 'render') {
      // Seitenvorschau als PNG (poppler); optional Texterkennung (Tesseract) für gescannte PDFs.
      await need(ctx, 'pdf_tool', 'poppler');
      const page = num(args, 'page', 1, 1, 10_000);
      const outRel = str(args, 'output', { optional: true, max: 500 }) || `.agentix/pdf/seite-${page}`;
      const outAbs = await resolveInside(ctx.workspace, outRel);
      await fs.mkdir(path.dirname(outAbs), { recursive: true });
      const result = await ctx.runAs('pdftoppm', ['-png', '-r', String(num(args, 'dpi', 110, 36, 300)), '-f', String(page), '-l', String(page), '-singlefile', String(payload.input), outAbs], { cwd: ctx.workspace, timeoutMs: 120_000 });
      if (result.exitCode !== 0) throw new Error(`Rendern fehlgeschlagen: ${result.stderr.slice(0, 300)}`);
      let ocr = '';
      if (args.ocr === true) {
        const tess = await ensureDependency('tesseract', ctx.cacheDir, log(ctx, 'pdf_tool'));
        if (tess.missing) ocr = `\nOCR nicht verfügbar: ${tess.missing}`;
        else { const text = await ctx.runAs('tesseract', [`${outAbs}.png`, 'stdout', '-l', 'deu+eng'], { cwd: ctx.workspace, timeoutMs: 180_000 }); ocr = `\nErkannter Text (OCR, kann Fehler enthalten):\n${truncate(text.stdout, 20_000)}`; }
      }
      ctx.fileEvent('create', relativeTo(ctx.workspace, `${outAbs}.png`));
      return ok(`Seite ${page} gerendert: ${relativeTo(ctx.workspace, `${outAbs}.png`)}${ocr}`);
    }
    const data = await python(ctx, script, payload);
    for (const file of [payload.output, ...((data.files as string[] | undefined) ?? [])].filter(Boolean) as string[]) ctx.fileEvent(action === 'create' ? 'create' : 'save', relativeTo(ctx.workspace, file));
    if (action === 'text') return ok(`${data.empty ? 'Hinweis: keine Textebene gefunden – vermutlich gescannt; render mit ocr=true nutzen.\n' : ''}${String(data.text)}`, { pages: data.pages });
    const summary = { ...data }; delete summary.text;
    return ok(`PDF ${action}: ${JSON.stringify(summary).slice(0, 4000)}${payload.output ? `\nGeprüft: Ergebnisdatei öffnet sich, ${data.pages} Seite(n).` : ''}`, summary);
  },
};

// ── Datenbanken ───────────────────────────────────────────────────────────────────────────────────────────────────
export type SqlKind = 'read' | 'write' | 'destructive';
/** Deterministische Einstufung von SQL (Kommentare/Strings entfernt). */
export function classifySql(sql: string): SqlKind {
  const clean = sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "''").trim();
  const statements = clean.split(';').map((part) => part.trim()).filter(Boolean);
  let kind: SqlKind = 'read';
  for (const statement of statements) {
    const lower = statement.toLowerCase();
    if (/^(drop|truncate)\b/.test(lower) || /^alter\b[\s\S]*\bdrop\b/.test(lower) || (/^(delete|update)\b/.test(lower) && !/\bwhere\b/.test(lower))) return 'destructive';
    if (!/^(select|with|explain|show|describe|desc|pragma\s+(table_info|index_list|index_info|foreign_key_list|database_list)|values)\b/.test(lower) || /\b(insert|update|delete|merge|create|alter|grant|revoke|replace|attach|detach|vacuum|reindex)\b/.test(lower.replace(/^with\b[\s\S]*?\)\s*select\b/, 'select'))) kind = 'write';
  }
  return kind;
}

const DB_PY = String.raw`
import json, sys, sqlite3, csv, os, shutil
a = json.loads(sys.argv[1]); act = a['action']; db = a['db']
def out(**kw): print(json.dumps(kw, ensure_ascii=False, default=str)); sys.exit(0)
def ro(): c = sqlite3.connect('file:%s?mode=ro' % db, uri=True); c.execute('PRAGMA query_only=ON'); return c
if act == 'inspect':
    c = ro(); tables = []
    for (name, typ) in c.execute("select name, type from sqlite_master where type in ('table','view') and name not like 'sqlite_%' order by name"):
        cols = [{'name': r[1], 'type': r[2], 'notnull': bool(r[3]), 'pk': bool(r[5])} for r in c.execute('PRAGMA table_info("%s")' % name.replace('"', '""'))]
        idx = [r[1] for r in c.execute('PRAGMA index_list("%s")' % name.replace('"', '""'))]
        count = c.execute('select count(*) from "%s"' % name.replace('"', '""')).fetchone()[0] if typ == 'table' else None
        tables.append({'name': name, 'type': typ, 'rows': count, 'columns': cols, 'indexes': idx})
    out(tables=tables, size=os.path.getsize(db))
if act == 'query':
    c = ro(); cur = c.execute(a['sql']); cols = [d[0] for d in cur.description or []]; rows = cur.fetchmany(int(a.get('limit', 200)) + 1)
    more = len(rows) > int(a.get('limit', 200)); rows = rows[:int(a.get('limit', 200))]
    if a.get('export'):
        with open(a['export'], 'w', newline='', encoding='utf-8') as f:
            if a.get('format') == 'json': json.dump([dict(zip(cols, r)) for r in rows + cur.fetchall()], f, ensure_ascii=False, default=str)
            else: w = csv.writer(f); w.writerow(cols); w.writerows(rows + cur.fetchall())
    out(columns=cols, rows=[list(r) for r in rows], truncated=more)
if act == 'backup':
    src = ro(); dst = sqlite3.connect(a['output']); src.backup(dst); dst.close()
    chk = sqlite3.connect(a['output']).execute('PRAGMA integrity_check').fetchone()[0]
    out(output=a['output'], integrity=chk)
if act == 'execute':
    if a.get('backup'): shutil.copy2(db, a['backup'])
    c = sqlite3.connect(db); before = c.total_changes
    try: c.executescript(a['sql']); c.commit()
    except Exception as e: c.rollback(); out(error='Ausführung abgebrochen, nichts geändert: %s' % e)
    out(changes=c.total_changes - before, backup=a.get('backup'))
if act == 'import_csv':
    c = sqlite3.connect(db); f = open(a['csv'], newline='', encoding='utf-8'); r = csv.reader(f); head = next(r)
    q = '"%s"' % a['table'].replace('"', '""'); cols = ','.join('"%s"' % h.replace('"', '""') for h in head)
    c.execute('create table if not exists %s (%s)' % (q, cols)); n = 0
    for row in r: c.execute('insert into %s (%s) values (%s)' % (q, cols, ','.join('?' * len(head))), row); n += 1
    c.commit(); out(imported=n, table=a['table'])
out(error='Unbekannte Aktion %s' % act)
`;

/** Verbindungs-URL aus einem Secret (nie aus dem Prompt) → Umgebungsvariablen für psql/mysql. */
export function connectionEnv(engine: 'postgres' | 'mysql', url: string, readOnly: boolean): Record<string, string> {
  const parsed = new URL(url);
  const user = decodeURIComponent(parsed.username); const pass = decodeURIComponent(parsed.password);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (engine === 'postgres') return { PGHOST: parsed.hostname, PGPORT: parsed.port || '5432', PGUSER: user, PGPASSWORD: pass, PGDATABASE: database, PGSSLMODE: parsed.searchParams.get('sslmode') ?? 'prefer', PGCONNECT_TIMEOUT: '15', ...(readOnly ? { PGOPTIONS: '-c default_transaction_read_only=on' } : {}) };
  return { MYSQL_HOST: parsed.hostname, MYSQL_TCP_PORT: parsed.port || '3306', MYSQL_PWD: pass, AGENTIX_MYSQL_USER: user, AGENTIX_MYSQL_DB: database };
}

async function dbTarget(args: Record<string, unknown>, ctx: ToolContext) {
  const engine = (str(args, 'engine', { optional: true, max: 20 }) || 'sqlite') as 'sqlite' | 'postgres' | 'mysql';
  if (engine === 'sqlite') return { engine, file: await resolveInside(ctx.workspace, str(args, 'database', { max: 500 }), { mustExist: str(args, 'action', { optional: true }) !== 'import_csv' }) };
  const secretName = str(args, 'connection', { max: 120 });
  if (!/^[A-Z0-9_]+$/.test(secretName)) throw new Error('connection ist der NAME eines Worker-Secrets (z. B. DATABASE_URL), nie die URL selbst.');
  const url = ctx.secrets[secretName];
  if (!url) throw new Error(`Secret ${secretName} ist im Worker nicht vorhanden. In Agentix unter Integrationen → PostgreSQL/Datenbank hinterlegen.`);
  return { engine, url };
}

async function cliQuery(ctx: ToolContext, engine: 'postgres' | 'mysql', url: string, sql: string, readOnly: boolean) {
  await need(ctx, 'db', engine === 'postgres' ? 'psql' : 'mysql');
  const env = connectionEnv(engine, url, readOnly);
  const result = engine === 'postgres'
    ? await ctx.runAs('psql', ['-X', '-A', '-F', '\t', '--pset', 'footer=off', '-v', 'ON_ERROR_STOP=1', '-c', sql], { cwd: ctx.workspace, timeoutMs: 120_000, env })
    : await ctx.runAs('mysql', ['-h', env.MYSQL_HOST, '-P', env.MYSQL_TCP_PORT, '-u', env.AGENTIX_MYSQL_USER, '-B', '-D', env.AGENTIX_MYSQL_DB, '-e', `${readOnly ? 'SET SESSION TRANSACTION READ ONLY; ' : ''}${sql}`], { cwd: ctx.workspace, timeoutMs: 120_000, env: { MYSQL_PWD: env.MYSQL_PWD } });
  // Zugangsdaten nie zurückgeben (auch nicht in Fehlermeldungen).
  const scrub = (text: string) => [env.PGPASSWORD, env.MYSQL_PWD, url].filter(Boolean).reduce((acc, secret) => acc.split(secret!).join('***'), text);
  if (result.exitCode !== 0) throw new Error(scrub(truncate(result.stderr || result.stdout, 1500)));
  return scrub(result.stdout);
}

const PG_INSPECT = "select table_schema, table_name, column_name, data_type, is_nullable from information_schema.columns where table_schema not in ('pg_catalog','information_schema') order by 1,2,ordinal_position";
const MY_INSPECT = 'select table_schema, table_name, column_name, data_type, is_nullable from information_schema.columns where table_schema = database() order by 2, ordinal_position';

const dbTools: ToolImplementation[] = [
  {
    name: 'db_inspect', permission: 'read', available: (caps) => (caps.python ? null : 'Python 3 nicht verfügbar'),
    async run(args, ctx) {
      const target = await dbTarget(args, ctx);
      if (target.engine === 'sqlite') { const data = await python(ctx, await helper(ctx, 'agentix_db.py', DB_PY), { action: 'inspect', db: target.file }); return ok(`SQLite-Schema (${relativeTo(ctx.workspace, target.file!)}, ${data.size} Bytes):\n${JSON.stringify(data.tables, null, 1).slice(0, 30_000)}`, data); }
      return ok(`Schema (${target.engine}):\n${truncate(await cliQuery(ctx, target.engine, target.url!, target.engine === 'postgres' ? PG_INSPECT : MY_INSPECT, true), 30_000)}`);
    },
  },
  {
    name: 'db_query', permission: 'read', available: (caps) => (caps.python ? null : 'Python 3 nicht verfügbar'),
    async run(args, ctx) {
      const sql = str(args, 'sql', { max: 20_000 });
      const kind = classifySql(sql);
      if (kind !== 'read') throw new Error(`db_query führt nur lesende Abfragen aus (erkannt: ${kind === 'destructive' ? 'zerstörend' : 'schreibend'}). Für Änderungen db_execute – das braucht deine Freigabe.`);
      const target = await dbTarget(args, ctx);
      const exportRel = str(args, 'export', { optional: true, max: 500 });
      if (target.engine === 'sqlite') {
        const exportAbs = exportRel ? (ctx.assertWritable(exportRel), await resolveInside(ctx.workspace, exportRel)) : undefined;
        const data = await python(ctx, await helper(ctx, 'agentix_db.py', DB_PY), { action: 'query', db: target.file, sql, limit: num(args, 'limit', 200, 1, 5000), export: exportAbs, format: args.format === 'json' ? 'json' : 'csv' });
        if (exportAbs) ctx.fileEvent('create', exportRel);
        const rows = data.rows as unknown[][]; const cols = data.columns as string[];
        return ok(`${cols.join('\t')}\n${rows.map((row) => row.join('\t')).join('\n')}${data.truncated ? '\n… (weitere Zeilen, limit erhöhen oder export nutzen)' : ''}${exportRel ? `\nExportiert: ${exportRel}` : ''}`, { rows: rows.length });
      }
      return ok(truncate(await cliQuery(ctx, target.engine, target.url!, sql, true), 30_000));
    },
  },
  {
    name: 'db_execute', permission: 'execute', available: (caps) => (caps.python ? null : 'Python 3 nicht verfügbar'),
    async run(args, ctx) {
      const action = str(args, 'action', { optional: true, max: 20 }) || 'execute';
      const target = await dbTarget(args, ctx);
      if (action === 'backup') {
        const rel = str(args, 'output', { max: 500 }); ctx.assertWritable(rel); const abs = await resolveInside(ctx.workspace, rel);
        if (target.engine === 'sqlite') { const data = await python(ctx, await helper(ctx, 'agentix_db.py', DB_PY), { action: 'backup', db: target.file, output: abs }); ctx.fileEvent('create', rel); return ok(`Sicherung erstellt: ${rel} (Integritätsprüfung: ${data.integrity})`); }
        const env = connectionEnv(target.engine, target.url!, true);
        const dump = target.engine === 'postgres' ? await ctx.runAs('pg_dump', ['--no-owner', '-f', abs], { cwd: ctx.workspace, timeoutMs: 900_000, env }) : await ctx.runAs('mysqldump', ['-h', env.MYSQL_HOST, '-P', env.MYSQL_TCP_PORT, '-u', env.AGENTIX_MYSQL_USER, `--result-file=${abs}`, env.AGENTIX_MYSQL_DB], { cwd: ctx.workspace, timeoutMs: 900_000, env: { MYSQL_PWD: env.MYSQL_PWD } });
        if (dump.exitCode !== 0) throw new Error(`Sicherung fehlgeschlagen: ${truncate(dump.stderr, 500).split(env.PGPASSWORD ?? env.MYSQL_PWD ?? '\0').join('***')}`);
        ctx.fileEvent('create', rel); return ok(`Sicherung erstellt: ${rel}`);
      }
      if (action === 'import_csv') {
        if (target.engine !== 'sqlite') throw new Error('CSV-Import ist für SQLite umgesetzt; für PostgreSQL/MySQL COPY bzw. LOAD DATA über db_execute nutzen.');
        const csv = await resolveInside(ctx.workspace, str(args, 'csv', { max: 500 }), { mustExist: true });
        const data = await python(ctx, await helper(ctx, 'agentix_db.py', DB_PY), { action: 'import_csv', db: target.file, csv, table: str(args, 'table', { max: 120 }) });
        return ok(`${data.imported} Zeilen in ${data.table} importiert.`);
      }
      const sql = str(args, 'sql', { max: 200_000 });
      const kind = classifySql(sql);
      if (kind === 'destructive' && args.confirmDestructive !== true) throw new Error('Zerstörende Anweisung erkannt (DROP/TRUNCATE/DELETE oder UPDATE ohne WHERE). Nur mit confirmDestructive=true – und nach Freigabe durch den Nutzer.');
      if (target.engine === 'sqlite') {
        const backup = path.join(path.dirname(target.file!), `.${path.basename(target.file!)}.vor-aenderung-${Date.now()}.bak`);
        const data = await python(ctx, await helper(ctx, 'agentix_db.py', DB_PY), { action: 'execute', db: target.file, sql, backup });
        ctx.fileEvent('modify', relativeTo(ctx.workspace, target.file!));
        return ok(`${data.changes} Zeile(n) geändert (${kind === 'destructive' ? 'zerstörend' : 'schreibend'}). Sicherung vorher: ${relativeTo(ctx.workspace, backup)}`);
      }
      return ok(truncate(await cliQuery(ctx, target.engine, target.url!, sql, false), 20_000));
    },
  },
];

// ── .NET ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Diagnostic { file: string; line: number; column: number; severity: 'error' | 'warning'; code: string; message: string }
export function parseMsbuild(output: string): Diagnostic[] {
  const seen = new Set<string>(); const list: Diagnostic[] = [];
  for (const match of output.matchAll(/^\s*(.+?)\((\d+),(\d+)(?:,\d+,\d+)?\): (error|warning) ([A-Z]+\d+): (.+?)(?: \[[^\]]+\])?$/gm)) {
    const item = { file: match[1].trim(), line: Number(match[2]), column: Number(match[3]), severity: match[4] as Diagnostic['severity'], code: match[5], message: match[6].trim() };
    const key = `${item.file}:${item.line}:${item.code}:${item.message}`;
    if (!seen.has(key)) { seen.add(key); list.push(item); }
  }
  return list;
}
export function parseTrx(xml: string): { total: number; passed: number; failed: number; skipped: number; failures: Array<{ name: string; message: string }> } | null {
  const counters = xml.match(/<Counters\b([^>]*)\/?>/);
  if (!counters) return null;
  const get = (name: string) => Number(counters[1].match(new RegExp(`\\b${name}="(\\d+)"`))?.[1] ?? 0);
  const failures = [...xml.matchAll(/<UnitTestResult\b[^>]*testName="([^"]+)"[^>]*outcome="Failed"[\s\S]*?<Message>([\s\S]*?)<\/Message>/g)].map((match) => ({ name: match[1], message: match[2].trim().slice(0, 400) }));
  return { total: get('total'), passed: get('passed'), failed: get('failed'), skipped: get('notExecuted'), failures };
}

const dotnetTool: ToolImplementation = {
  name: 'dotnet_run', permission: 'execute', available: (caps) => (caps.os === 'linux' || caps.os === 'win32' || caps.os === 'darwin' ? null : 'Plattform nicht unterstützt'),
  async run(args, ctx) {
    const action = str(args, 'action', { max: 20 });
    const projectRel = str(args, 'project', { optional: true, max: 500 }) || '.';
    const project = await resolveInside(ctx.workspace, projectRel, { mustExist: true });
    if (action === 'info') {
      const deps = await checkDependencies(['dotnet'], ctx.cacheDir);
      const files = (await runProcess('find', [project, '-maxdepth', '4', '(', '-name', '*.sln', '-o', '-name', '*.csproj', '-o', '-name', '*.fsproj', ')', '-not', '-path', '*/bin/*', '-not', '-path', '*/obj/*'], { cwd: ctx.workspace, timeoutMs: 20_000 })).stdout.split('\n').filter(Boolean);
      const frameworks = await Promise.all(files.filter((file) => /proj$/.test(file)).slice(0, 20).map(async (file) => `${relativeTo(ctx.workspace, file)}: ${(await fs.readFile(file, 'utf8').catch(() => '')).match(/<TargetFrameworks?>([^<]+)</)?.[1] ?? 'unbekannt'}`));
      return ok(`${describeDeps(deps)}\nProjekte/Lösungen:\n${files.map((file) => `- ${relativeTo(ctx.workspace, file)}`).join('\n') || '- keine gefunden'}\nZielframeworks:\n${frameworks.join('\n') || '-'}`);
    }
    if (!['restore', 'build', 'test', 'publish'].includes(action)) throw new Error('action: info | restore | build | test | publish');
    await need(ctx, 'dotnet_run', 'dotnet');
    const resultsDir = path.join(ctx.workspace, '.agentix', 'test-results');
    const extra = action === 'test' ? ['--logger', 'trx;LogFileName=agentix.trx', '--results-directory', resultsDir] : action === 'publish' ? ['-o', path.join(ctx.workspace, str(args, 'output', { optional: true, max: 300 }) || 'publish')] : [];
    const configuration = action === 'restore' ? [] : ['-c', str(args, 'configuration', { optional: true, max: 30 }) || (action === 'publish' ? 'Release' : 'Debug')];
    const result = await ctx.runAs('dotnet', [action, project, '-nologo', ...configuration, ...extra], { cwd: ctx.workspace, timeoutMs: 1_800_000, env: { DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' } });
    const diagnostics = parseMsbuild(`${result.stdout}\n${result.stderr}`);
    const errors = diagnostics.filter((item) => item.severity === 'error');
    let tests = '';
    if (action === 'test') {
      const trx = await fs.readFile(path.join(resultsDir, 'agentix.trx'), 'utf8').catch(() => '');
      const parsed = parseTrx(trx);
      tests = parsed ? `\nTests: ${parsed.passed}/${parsed.total} bestanden, ${parsed.failed} fehlgeschlagen, ${parsed.skipped} übersprungen${parsed.failures.length ? `\n${parsed.failures.slice(0, 10).map((item) => `✗ ${item.name}: ${item.message}`).join('\n')}` : ''}` : '\nKein Testergebnis (TRX) gefunden.';
    }
    return { content: `dotnet ${action}: Exit-Code ${result.exitCode}, ${errors.length} Fehler, ${diagnostics.length - errors.length} Warnungen${tests}\n${diagnostics.slice(0, 30).map((item) => `${item.severity === 'error' ? '✗' : '!'} ${item.file}:${item.line}:${item.column} ${item.code} ${item.message}`).join('\n')}${result.exitCode !== 0 && !diagnostics.length ? `\n${truncate(result.stdout + result.stderr, 3000)}` : ''}`, isError: result.exitCode !== 0, data: { errors: errors.length, diagnostics: diagnostics.length } };
  },
};

// ── Godot ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function parseGodotProject(text: string) {
  const value = (key: string) => text.match(new RegExp(`^${key.replace('/', '\\/')}\\s*=\\s*(.+)$`, 'm'))?.[1]?.trim() ?? null;
  const features = value('config/features')?.match(/"([^"]+)"/g)?.map((item) => item.slice(1, -1)) ?? [];
  const autoload = text.match(/^\[autoload\]([\s\S]*?)(?=^\[|(?![\s\S]))/m)?.[1].split('\n').filter((line) => line.includes('=')).map((line) => line.split('=')[0].trim()) ?? [];
  return { name: value('config/name')?.replace(/^"|"$/g, '') ?? null, engine: features.find((item) => /^\d+\.\d+$/.test(item)) ?? null, features, mainScene: value('run/main_scene')?.replace(/^"|"$/g, '') ?? null, autoload, csharp: /^\[dotnet\]/m.test(text) };
}
/** Projekt-Version vs. Engine-Version: andere Hauptversion → ablehnen; Projekt neuer als Engine → ablehnen; Engine neuer → Hinweis. */
export function godotCompatibility(projectVersion: string | null, engineVersion: string | null): { ok: boolean; note: string } {
  if (!projectVersion || !engineVersion) return { ok: true, note: 'Version nicht feststellbar – Prüfung übersprungen.' };
  const [pMajor, pMinor] = projectVersion.split('.').map(Number); const [eMajor, eMinor] = engineVersion.split('.').map(Number);
  if (pMajor !== eMajor) return { ok: false, note: `Projekt ist für Godot ${projectVersion}, Engine ist ${engineVersion} – andere Hauptversion, nicht kompatibel.` };
  if (pMinor > eMinor) return { ok: false, note: `Projekt braucht Godot ${projectVersion}, Engine ist älter (${engineVersion}). AGENTIX_GODOT_VERSION anpassen.` };
  if (pMinor < eMinor) return { ok: true, note: `Projekt ist für Godot ${projectVersion}; Engine ${engineVersion} ist neuer – beim Speichern kann das Projekt aktualisiert werden.` };
  return { ok: true, note: `Versionen passen (${projectVersion}).` };
}
const godotErrors = (text: string) => [...new Set(text.split('\n').filter((line) => /(SCRIPT ERROR|Parse Error|ERROR:|Failed to load)/.test(line)).map((line) => line.trim()))].slice(0, 40);

const godotTool: ToolImplementation = {
  name: 'godot_project', permission: 'execute', available: (caps) => (caps.os === 'linux' || process.env.GODOT_PATH ? null : 'Godot-Automatik nur unter Linux oder mit GODOT_PATH'),
  async run(args, ctx) {
    const action = str(args, 'action', { max: 20 });
    const dir = await resolveInside(ctx.workspace, str(args, 'project', { optional: true, max: 500 }) || '.', { mustExist: true });
    const config = await fs.readFile(path.join(dir, 'project.godot'), 'utf8').catch(() => null);
    if (!config) throw new Error(`Kein project.godot in ${relativeTo(ctx.workspace, dir)} gefunden.`);
    const info = parseGodotProject(config);
    const listing = (await runProcess('find', [dir, '-type', 'f', '(', '-name', '*.gd', '-o', '-name', '*.tscn', '-o', '-name', '*.cs', ')', '-not', '-path', '*/.godot/*'], { cwd: ctx.workspace, timeoutMs: 20_000 })).stdout.split('\n').filter(Boolean);
    const scripts = listing.filter((file) => file.endsWith('.gd'));
    if (action === 'info') {
      const engine = (await checkDependencies(['godot'], ctx.cacheDir))[0];
      const compat = godotCompatibility(info.engine, engine.version?.match(/\d+\.\d+(\.\d+)?/)?.[0] ?? null);
      const presets = (await fs.readFile(path.join(dir, 'export_presets.cfg'), 'utf8').catch(() => '')).match(/^name="([^"]+)"/gm)?.map((line) => line.slice(6, -1)) ?? [];
      return ok(`Godot-Projekt „${info.name ?? '?'}“ · Projekt-Version ${info.engine ?? 'unbekannt'} · Hauptszene ${info.mainScene ?? '-'}${info.csharp ? ' · C#' : ''}\nSkripte: ${scripts.length} GDScript, ${listing.filter((file) => file.endsWith('.cs')).length} C# · Szenen: ${listing.filter((file) => file.endsWith('.tscn')).length}\nAutoloads: ${info.autoload.join(', ') || '-'} · Export-Vorlagen: ${presets.join(', ') || 'keine'}\nEngine: ${engine.missing ? `nicht installiert (wird bei Bedarf Godot ${GODOT_VERSION} geladen, SHA-512 geprüft)` : engine.version} · ${compat.note}`, { ...info, scripts: scripts.length });
    }
    const engine = await need(ctx, 'godot_project', 'godot');
    const compat = godotCompatibility(info.engine, engine.version?.match(/\d+\.\d+(\.\d+)?/)?.[0] ?? null);
    if (!compat.ok) throw new Error(compat.note);
    const godot = (extra: string[], timeoutMs = 600_000) => ctx.runAs(engine.path!, ['--headless', '--path', dir, ...extra], { cwd: dir, timeoutMs, env: { HOME: path.join(ctx.cacheDir, 'godot-home') } });
    if (action === 'import') { const result = await godot(['--import'], 900_000); const errors = godotErrors(result.stdout + result.stderr); return { content: `Import: Exit-Code ${result.exitCode}, ${errors.length} Fehler · ${compat.note}\n${errors.join('\n')}`, isError: result.exitCode !== 0 }; }
    if (action === 'check') {
      const problems: string[] = [];
      for (const file of scripts.slice(0, 200)) {
        const result = await godot(['--check-only', '--script', `res://${relativeTo(dir, file)}`], 60_000);
        const errors = godotErrors(result.stdout + result.stderr);
        if (result.exitCode !== 0 || errors.length) problems.push(`✗ ${relativeTo(dir, file)}\n  ${errors.slice(0, 5).join('\n  ') || `Exit-Code ${result.exitCode}`}`);
      }
      return { content: `GDScript-Prüfung: ${scripts.length - problems.length}/${Math.min(scripts.length, 200)} ohne Fehler${scripts.length > 200 ? ' (erste 200 geprüft)' : ''}\n${problems.join('\n')}`, isError: problems.length > 0, data: { checked: Math.min(scripts.length, 200), failed: problems.length } };
    }
    if (action === 'run' && !info.mainScene) throw new Error('Keine Hauptszene: in project.godot fehlt run/main_scene (Projekt → Projekteinstellungen → Anwendung → Ausführen).');
    if (action === 'run') { const result = await godot(['--quit-after', String(num(args, 'frames', 300, 10, 20_000))], 300_000); const errors = godotErrors(result.stdout + result.stderr); return { content: `Lauf (${num(args, 'frames', 300, 10, 20_000)} Frames, ohne Bildschirm): Exit-Code ${result.exitCode}, ${errors.length} Fehler\n${errors.join('\n')}\n${truncate(result.stdout, 2000)}`, isError: result.exitCode !== 0 || errors.length > 0 }; }
    if (action === 'test') {
      const gut = await fs.access(path.join(dir, 'addons', 'gut', 'gut_cmdln.gd')).then(() => true, () => false);
      const gdunit = await fs.access(path.join(dir, 'addons', 'gdUnit4')).then(() => true, () => false);
      if (!gut && !gdunit) return { content: 'Kein Testframework gefunden (GUT unter addons/gut oder gdUnit4 unter addons/gdUnit4).', isError: true };
      const result = gut ? await godot(['-s', 'res://addons/gut/gut_cmdln.gd', '-gexit'], 900_000) : await godot(['-s', 'res://addons/gdUnit4/bin/GdUnitCmdTool.gd', '--ignoreHeadlessMode', '-a', 'res://'], 900_000);
      return { content: `Tests (${gut ? 'GUT' : 'gdUnit4'}): Exit-Code ${result.exitCode}\n${truncate(result.stdout + result.stderr, 6000)}`, isError: result.exitCode !== 0 };
    }
    if (action === 'export') {
      const preset = str(args, 'preset', { max: 100 }); const outRel = str(args, 'output', { max: 300 });
      const templates = path.join(ctx.cacheDir, 'godot-home', '.local', 'share', 'godot', 'export_templates');
      if (!(await fs.readdir(templates).catch(() => [])).length) throw new Error(`Export braucht die Godot-Exportvorlagen (${GODOT_VERSION}, ca. 1 GB). Sie werden nicht automatisch geladen; im Worker-Cache unter ${relativeTo(ctx.cacheDir, templates)} ablegen oder ein Godot-Export-Image nutzen.`);
      ctx.assertWritable(outRel);
      const result = await godot(['--export-release', preset, path.join(ctx.workspace, outRel)], 1_800_000);
      return { content: `Export „${preset}“: Exit-Code ${result.exitCode}\n${godotErrors(result.stdout + result.stderr).join('\n')}`, isError: result.exitCode !== 0 };
    }
    throw new Error('action: info | import | check | run | test | export');
  },
};

// ── Unity ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function parseUnityVersion(text: string) { return text.match(/m_EditorVersion:\s*([^\s]+)/)?.[1] ?? null; }

const unityTool: ToolImplementation = {
  name: 'unity_project', permission: 'execute', available: () => null,
  async run(args, ctx) {
    const action = str(args, 'action', { max: 20 });
    const dir = await resolveInside(ctx.workspace, str(args, 'project', { optional: true, max: 500 }) || '.', { mustExist: true });
    const version = parseUnityVersion(await fs.readFile(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'), 'utf8').catch(() => ''));
    if (!version) throw new Error('Kein Unity-Projekt (ProjectSettings/ProjectVersion.txt fehlt).');
    const files = (await runProcess('find', [path.join(dir, 'Assets'), '-type', 'f', '-not', '-path', '*/.*'], { cwd: ctx.workspace, timeoutMs: 30_000 })).stdout.split('\n').filter(Boolean);
    const assets = files.filter((file) => !file.endsWith('.meta'));
    const metas = new Set(files.filter((file) => file.endsWith('.meta')).map((file) => file.slice(0, -5)));
    const missingMeta = assets.filter((file) => !metas.has(file));
    const editor = process.env.UNITY_PATH ?? (await which('unity-editor')) ?? (await which('Unity'));
    const license = Boolean(ctx.secrets.UNITY_LICENSE || (ctx.secrets.UNITY_SERIAL && ctx.secrets.UNITY_EMAIL && ctx.secrets.UNITY_PASSWORD));
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'Packages', 'manifest.json'), 'utf8').catch(() => '{}')) as { dependencies?: Record<string, string> };
    const summary = `Unity ${version} · ${assets.filter((file) => file.endsWith('.cs')).length} C#-Skripte · ${assets.filter((file) => file.endsWith('.unity')).length} Szenen · ${Object.keys(manifest.dependencies ?? {}).length} Pakete\nEditor im Worker: ${editor ?? 'nicht vorhanden'} · Lizenz: ${license ? 'hinterlegt' : 'nicht hinterlegt'}`;
    if (action === 'info') return ok(summary);
    if (action === 'check') {
      // Ohne Editor möglich: fehlende .meta-Dateien (häufige Ursache für kaputte Referenzen), Paketversionen.
      return { content: `${summary}\nFehlende .meta-Dateien: ${missingMeta.length}${missingMeta.length ? `\n${missingMeta.slice(0, 30).map((file) => `- ${relativeTo(dir, file)}`).join('\n')}` : ''}\nHinweis: Kompilieren und Tests brauchen den Unity-Editor ${version} und eine Lizenz.`, isError: missingMeta.length > 0 };
    }
    if (!editor || !license) {
      throw new Error(`${action === 'test' ? 'Tests' : 'Build'} nicht möglich: ${!editor ? `kein Unity-Editor ${version} im Worker` : ''}${!editor && !license ? ' und ' : ''}${!license ? 'keine Unity-Lizenz (Secret UNITY_LICENSE oder UNITY_SERIAL/UNITY_EMAIL/UNITY_PASSWORD)' : ''}. Unity Personal ist kostenlos, braucht aber dein Unity-Konto zur Aktivierung; der Editor (~5 GB) ist nicht auf den kostenlosen Runnern vorinstalliert. Ohne beides prüft Agentix mit action=check.`);
    }
    const logFile = path.join(ctx.workspace, '.agentix', `unity-${action}.log`);
    const base = ['-batchmode', '-nographics', '-projectPath', dir, '-logFile', logFile];
    const extra = action === 'test' ? ['-runTests', '-testPlatform', str(args, 'platform', { optional: true, max: 20 }) || 'EditMode', '-testResults', path.join(ctx.workspace, '.agentix', 'unity-tests.xml')] : ['-quit', '-buildTarget', str(args, 'target', { optional: true, max: 40 }) || 'StandaloneLinux64', ...(typeof args.method === 'string' ? ['-executeMethod', args.method] : [])];
    const result = await ctx.runAs(editor, [...base, ...extra], { cwd: dir, timeoutMs: 3_600_000 });
    const logText = await fs.readFile(logFile, 'utf8').catch(() => '');
    const errors = [...new Set(logText.split('\n').filter((line) => /error CS\d+|Compilation failed|BuildFailedException/.test(line)).map((line) => line.trim()))].slice(0, 30);
    return { content: `Unity ${action}: Exit-Code ${result.exitCode}, ${errors.length} Fehler\n${errors.join('\n')}`, isError: result.exitCode !== 0 };
  },
};

// ── Abhängigkeiten ────────────────────────────────────────────────────────────────────────────────────────────────
const depsTool: ToolImplementation = {
  name: 'dependencies', permission: 'execute', available: () => null,
  async run(args, ctx) {
    const names = (strList(args, 'names').length ? strList(args, 'names') : ['ffmpeg', 'godot', 'dotnet', 'pypdf', 'poppler', 'tesseract', 'sqlite', 'psql', 'mysql']) as DepName[];
    const valid = names.filter((name) => ['ffmpeg', 'godot', 'dotnet', 'pypdf', 'poppler', 'tesseract', 'sqlite', 'psql', 'mysql'].includes(name));
    const list = args.install === true ? await Promise.all(valid.map((name) => ensureDependency(name, ctx.cacheDir, log(ctx, 'dependencies')))) : await checkDependencies(valid, ctx.cacheDir);
    return ok(`Werkzeuge im Worker (${process.platform}/${process.arch}):\n${describeDeps(list)}`, { missing: list.filter((dep) => dep.missing).map((dep) => dep.name) });
  },
};

export const devTools: ToolImplementation[] = [pdfTool, ...dbTools, dotnetTool, godotTool, unityTool, depsTool];
