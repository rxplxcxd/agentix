import { useEffect, useMemo, useState } from 'preact/hooks';
import type { RepoChoice } from '../../core/types';
import { navigate, relTime } from '../hooks';
import { grantWorkerAccess, loadRepos, needsWorkerGrant, repoKey, repoList, workerRepo, type RepoItem } from '../services/repos';
import { secrets, toast } from '../state';
import { Icon } from '../ui/icons';
import { Button, Pill, Sheet } from '../ui/primitives';

/**
 * Repository-Auswahl als eigene Oberfläche: zeigt alle Repositories, für die die App über deinen GitHub-Token Zugriff
 * hat. Für Repositories außerhalb des Worker-Repositories wird die Freigabe des Tokens für den Worker ausdrücklich erfragt.
 */
export function RepoPicker({ open, question, current, onPick, onClose, allowNone = true }: { open: boolean; question?: string | null; current: RepoChoice | null; onPick: (repo: RepoChoice | null) => void; onClose: () => void; allowNone?: boolean }) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<RepoItem | null>(null);
  const [granting, setGranting] = useState(false);
  useEffect(() => { if (!open) { setPending(null); setQuery(''); return; } setLoading(true); void loadRepos().finally(() => setLoading(false)); }, [open, secrets.value?.GITHUB_PAT]);
  const state = repoList.value;
  const worker = workerRepo();
  const items = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = (state?.items ?? []).filter((repo) => !needle || `${repo.owner}/${repo.name}`.toLowerCase().includes(needle));
    return list.sort((a, b) => Number(current ? repoKey(b) === repoKey(current) : 0) - Number(current ? repoKey(a) === repoKey(current) : 0) || (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
  }, [state, query, current?.owner, current?.name]);
  const choose = (repo: RepoItem) => {
    if (needsWorkerGrant(repo)) { setPending(repo); return; }
    onPick(strip(repo));
  };
  const grant = async () => {
    if (!pending) return;
    setGranting(true);
    try { await grantWorkerAccess(); toast('Freigabe gespeichert – der Worker hat jetzt verschlüsselt Zugriff.', 'success'); onPick(strip(pending)); setPending(null); }
    catch (error) { toast(error instanceof Error ? error.message : String(error), 'error'); }
    finally { setGranting(false); }
  };
  return (
    <Sheet open={open} title="Repository wählen" onClose={onClose}>
      <div class="repo-picker">
        {question ? <p class="repo-question"><Icon name="git" size={16} /> {question}</p> : null}
        {pending ? (
          <div class="repo-grant">
            <strong>Zugriff auf {pending.owner}/{pending.name} erlauben?</strong>
            <p class="small">Dein Cloud-Worker läuft in <code>{worker ?? 'deinem Worker-Repository'}</code>. Für andere Repositories braucht er deinen GitHub-Token. Er wird verschlüsselt als Repository-Secret hinterlegt – genau wie bei der GitHub-Integration.</p>
            <ul class="small">
              <li>Zugriff nur auf Repositories, die dein Token ohnehin erlaubt.</li>
              <li>Agenten schreiben nur auf eigene <code>agentix/…</code>-Branches, nie direkt auf <code>{pending.defaultBranch}</code>.</li>
              <li>Pull Requests und Issues brauchen weiterhin deine Freigabe.</li>
              <li>Widerrufen: Einstellungen → Sicherheit bzw. Token bei GitHub löschen.</li>
            </ul>
            {!pending.canPush ? <p class="run-note small"><Icon name="alert" size={13} /> Dein Token hat für dieses Repository nur Lesezugriff – Agenten können lesen, aber keine Änderungen hochladen.</p> : null}
            <div class="row-gap"><Button variant="primary" loading={granting} onClick={() => void grant()}>Erlauben und auswählen</Button><Button variant="ghost" onClick={() => setPending(null)}>Zurück</Button></div>
          </div>
        ) : (
          <>
            <div class="repo-search">
              <Icon name="search" size={15} />
              <input type="search" value={query} placeholder="Repository suchen" aria-label="Repository suchen" onInput={(event) => setQuery((event.target as HTMLInputElement).value)} />
              <button type="button" class="icon-btn" aria-label="Liste neu laden" title="Neu laden" onClick={() => { setLoading(true); void loadRepos(true).finally(() => setLoading(false)); }}><Icon name="repeat" size={15} /></button>
            </div>
            {state?.error ? <div class="run-note error small"><Icon name="alert" size={13} /> {state.error} {/Token|Tresor/.test(state.error) ? <button type="button" class="link" onClick={() => { onClose(); navigate('setup'); }}>Einrichtung öffnen</button> : null}</div> : null}
            {loading && !state?.items.length ? <p class="muted small">Lade deine Repositories von GitHub …</p> : null}
            {state && !state.error && !loading ? <p class="muted small">{state.items.length} {state.items.length === 1 ? 'Repository' : 'Repositories'} mit Zugriff über deinen GitHub-Token. Fehlt eines? Bei GitHub im Token unter „Repository access“ freigeben.</p> : null}
            <div class="repo-list" role="listbox" aria-label="Repositories">
              {allowNone ? <button type="button" role="option" aria-selected={!current} class={`repo-item ${!current ? 'active' : ''}`} onClick={() => onPick(null)}><span class="repo-icon"><Icon name="close" size={15} /></span><span class="repo-text"><strong>Ohne Repository</strong><small class="muted">Agenten arbeiten im Worker-Arbeitsbereich</small></span></button> : null}
              {items.map((repo) => {
                const active = current ? repoKey(current) === repoKey(repo) : false;
                return (
                  <button type="button" role="option" aria-selected={active} key={repoKey(repo)} class={`repo-item ${active ? 'active' : ''}`} onClick={() => choose(repo)}>
                    <span class="repo-icon"><Icon name={repo.private ? 'lock' : 'globe'} size={15} /></span>
                    <span class="repo-text">
                      <strong class="clamp1"><span class="muted">{repo.owner}/</span>{repo.name}</strong>
                      <small class="muted">{repo.private ? 'privat' : 'öffentlich'} · {repo.defaultBranch}{repo.pushedAt ? ` · aktiv ${relTime(repo.pushedAt)}` : ''}</small>
                    </span>
                    {repoKey(repo) === worker ? <Pill tone="blue">Worker</Pill> : !repo.canPush ? <Pill>nur lesen</Pill> : null}
                    {active ? <Icon name="check" size={16} /> : null}
                  </button>
                );
              })}
              {state && !loading && !items.length && !state.error ? <p class="muted small">{query ? 'Kein Treffer.' : 'Dein Token hat Zugriff auf keine Repositories.'}</p> : null}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

const strip = (repo: RepoItem): RepoChoice => ({ owner: repo.owner, name: repo.name, defaultBranch: repo.defaultBranch, private: repo.private, canPush: repo.canPush });
