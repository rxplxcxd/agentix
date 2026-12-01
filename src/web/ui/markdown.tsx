import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { useEffect, useMemo, useRef } from 'preact/hooks';

const marked = new Marked({ gfm: true, breaks: false });
marked.use({
  renderer: {
    code({ text, lang }) {
      const language = (lang ?? '').split(/\s/)[0].replace(/[^\w+#-]/g, '');
      const escaped = text.replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!);
      return `<div class="code-block"><div class="code-head"><span>${language || 'Text'}</span><button type="button" class="code-copy" data-copy>Kopieren</button></div><pre><code class="${language ? `language-${language}` : ''}">${escaped}</code></pre></div>`;
    },
    table(token) {
      const header = `<tr>${token.header.map((cell) => `<th${cell.align ? ` style="text-align:${cell.align}"` : ''}>${this.parser.parseInline(cell.tokens)}</th>`).join('')}</tr>`;
      const body = token.rows.map((row) => `<tr>${row.map((cell) => `<td${cell.align ? ` style="text-align:${cell.align}"` : ''}>${this.parser.parseInline(cell.tokens)}</td>`).join('')}</tr>`).join('');
      return `<div class="table-wrap"><table><thead>${header}</thead><tbody>${body}</tbody></table></div>`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safe = /^(https?:|mailto:|#)/i.test(href) ? href : '#';
      return `<a href="${safe}"${title ? ` title="${title}"` : ''} target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
  },
});

let highlighter: Promise<typeof import('highlight.js/lib/core').default> | null = null;
function loadHighlighter() {
  highlighter ??= (async () => {
    const hljs = (await import('highlight.js/lib/core')).default;
    const languages = await Promise.all([
      import('highlight.js/lib/languages/javascript'), import('highlight.js/lib/languages/typescript'), import('highlight.js/lib/languages/python'), import('highlight.js/lib/languages/json'),
      import('highlight.js/lib/languages/bash'), import('highlight.js/lib/languages/xml'), import('highlight.js/lib/languages/css'), import('highlight.js/lib/languages/cpp'),
      import('highlight.js/lib/languages/csharp'), import('highlight.js/lib/languages/yaml'), import('highlight.js/lib/languages/diff'), import('highlight.js/lib/languages/markdown'), import('highlight.js/lib/languages/ini'),
    ]);
    const names = ['javascript', 'typescript', 'python', 'json', 'bash', 'xml', 'css', 'cpp', 'csharp', 'yaml', 'diff', 'markdown', 'ini'];
    languages.forEach((module, index) => hljs.registerLanguage(names[index], module.default));
    hljs.registerAliases(['js', 'jsx', 'mjs'], { languageName: 'javascript' }); hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
    hljs.registerAliases(['py'], { languageName: 'python' }); hljs.registerAliases(['sh', 'shell', 'zsh'], { languageName: 'bash' }); hljs.registerAliases(['html', 'svg'], { languageName: 'xml' }); hljs.registerAliases(['c++', 'h', 'hpp'], { languageName: 'cpp' }); hljs.registerAliases(['cs'], { languageName: 'csharp' }); hljs.registerAliases(['yml'], { languageName: 'yaml' }); hljs.registerAliases(['md'], { languageName: 'markdown' });
    return hljs;
  })();
  return highlighter;
}

export function renderMarkdown(text: string) {
  return DOMPurify.sanitize(marked.parse(text, { async: false }) as string, { ADD_ATTR: ['target', 'data-copy'] });
}

/** Sichere Markdown-Darstellung (DOMPurify), Code-Kopieren, Syntax-Hervorhebung bei Bedarf. */
const CARET = '<span class="type-caret" aria-hidden="true"></span>';
/** Setzt den Schreibcursor an das Ende des letzten Textblocks (innerhalb von Absatz, Listenpunkt, Code …). */
function withCaret(html: string) {
  const match = [...html.matchAll(/<\/(p|li|h[1-6]|code|td|th|blockquote)>/gi)].at(-1);
  if (!match || match.index == null) return html + CARET;
  return html.slice(0, match.index) + CARET + html.slice(match.index);
}

export function Markdown({ text, class: className, caret }: { text: string; class?: string; caret?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => (caret ? withCaret(renderMarkdown(text)) : renderMarkdown(text)), [text, caret]);
  useEffect(() => {
    const root = ref.current; if (!root) return;
    const blocks = root.querySelectorAll<HTMLElement>('pre code[class*="language-"]');
    if (blocks.length) void loadHighlighter().then((hljs) => blocks.forEach((block) => { if (!block.dataset.highlighted) { try { hljs.highlightElement(block); } catch { /* unbekannte Sprache */ } } }));
  }, [html]);
  const onClick = (event: MouseEvent) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-copy]');
    if (!button) return;
    const code = button.closest('.code-block')?.querySelector('code')?.textContent ?? '';
    void navigator.clipboard.writeText(code).then(() => { button.textContent = 'Kopiert'; setTimeout(() => { button.textContent = 'Kopieren'; }, 1600); });
  };
  return <div ref={ref} class={`prose ${className ?? ''}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Unified-Diff mit farbigen Zeilen. */
export function DiffView({ diff }: { diff: string }) {
  const lines = diff.split('\n');
  return (
    <div class="diff" role="region" aria-label="Änderungen">
      {lines.map((line, index) => {
        const kind = line.startsWith('+++') || line.startsWith('---') || line.startsWith('===') || line.startsWith('Index:') ? 'meta' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx';
        return <div key={index} class={`diff-line ${kind}`}>{line || ' '}</div>;
      })}
    </div>
  );
}
