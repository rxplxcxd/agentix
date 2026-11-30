import { getWorkspace, saveWorkspace } from './store';
import { now, type Project, type Task } from './types';
import { chatWithModel } from './workerClient';

const MAX_ROUNDS_PER_RUN = 6;

type ToolCall = { callId: string; name: string; args: Record<string, unknown> };
type Callbacks = { activity: (text: string) => void; approve: (call: ToolCall) => Promise<boolean>; final: (text: string) => void };

const declarations = [
  { name: 'list_projects', description: 'Listet vorhandene Projekte auf.', parameters: { type: 'object', properties: {} } },
  { name: 'create_project', description: 'Legt nach Nutzerfreigabe ein neues Projekt an.', parameters: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } }, required: ['name'] } },
  { name: 'update_project', description: 'Ändert nach Nutzerfreigabe Beschreibung eines Projekts.', parameters: { type: 'object', properties: { projectId: { type: 'string' }, description: { type: 'string' } }, required: ['projectId', 'description'] } },
  { name: 'list_tasks', description: 'Listet Aufgaben auf.', parameters: { type: 'object', properties: { projectId: { type: 'string' } } } },
  { name: 'create_task', description: 'Legt nach Nutzerfreigabe eine neue Aufgabe an. Sie startet nicht von allein.', parameters: { type: 'object', properties: { title: { type: 'string' }, prompt: { type: 'string' }, projectId: { type: 'string' } }, required: ['title', 'prompt'] } },
  { name: 'update_task_status', description: 'Ändert den Status einer vorhandenen Aufgabe.', parameters: { type: 'object', properties: { taskId: { type: 'string' }, status: { type: 'string', enum: ['pending', 'paused', 'cancelled', 'completed'] } }, required: ['taskId', 'status'] } },
  { name: 'list_project_notes', description: 'Listet Projektdateien/Notizen auf.', parameters: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'] } },
  { name: 'read_project_note', description: 'Liest den Inhalt einer Projektdatei.', parameters: { type: 'object', properties: { projectId: { type: 'string' }, name: { type: 'string' } }, required: ['projectId', 'name'] } },
  { name: 'write_project_note', description: 'Schreibt nach Nutzerfreigabe eine Projektdatei. Bestehenden Inhalt bitte zuerst lesen.', parameters: { type: 'object', properties: { projectId: { type: 'string' }, name: { type: 'string' }, content: { type: 'string' } }, required: ['projectId', 'name', 'content'] } },
];

const writeTools = new Set(['create_project', 'update_project', 'create_task', 'update_task_status', 'write_project_note']);

function currentTask(taskId: string) {
  const task = getWorkspace().tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('Aufgabe nicht gefunden.');
  return task;
}
function checkpoint(task: Task, text: string, kind: 'status' | 'tool' | 'checkpoint' | 'error' = 'checkpoint') {
  task.journal.push({ id: crypto.randomUUID(), at: now(), kind, text });
  task.checkpoints += 1;
  task.updatedAt = now();
}
function projectById(projectId: string) {
  const project = getWorkspace().projects.find((item) => item.id === projectId);
  if (!project) throw new Error('Projekt nicht gefunden.');
  return project;
}

export async function runAgentTask(taskId: string, providerId: string, model: string, callbacks: Callbacks) {
  const task = currentTask(taskId);
  task.status = 'running'; delete task.error;
  checkpoint(task, 'Agentenlauf gestartet.', 'status');
  await saveWorkspace();
  callbacks.activity('Aufgabe aufgenommen.');
  let rounds = 0;
  try {
    while (rounds < MAX_ROUNDS_PER_RUN) {
      const live = currentTask(taskId);
      if (live.status !== 'running') return;
      if (live.pendingTools.length) {
        const pending = live.pendingTools[0];
        if (writeTools.has(pending.name) && !pending.approved) {
          live.status = 'waiting';
          checkpoint(live, `Wartet auf Freigabe für ${pending.name}.`, 'status');
          await saveWorkspace();
          callbacks.activity(`Wartet auf deine Freigabe: ${pending.name}`);
          const allowed = await callbacks.approve(pending);
          if (live.status !== 'waiting') return;
          live.status = 'running';
          if (!allowed) {
            live.history.push({ role: 'tool', toolCallId: pending.callId, name: pending.name, content: 'Vom Nutzer abgelehnt; keine Änderung vorgenommen.' });
            live.pendingTools.shift();
            live.toolIndex += 1;
            checkpoint(live, `Werkzeug ${pending.name} vom Nutzer abgelehnt.`, 'tool');
            await saveWorkspace();
            continue;
          }
          pending.approved = true;
          live.pendingTools[0] = pending;
          await saveWorkspace();
        }
        callbacks.activity(`Werkzeug wird ausgeführt: ${pending.name}`);
        const result = await executeTool(taskId, pending.name, pending.args, live.toolIndex);
        live.history.push({ role: 'tool', toolCallId: pending.callId, name: pending.name, content: JSON.stringify(result) });
        live.pendingTools.shift();
        live.toolIndex += 1;
        checkpoint(live, `${pending.name} abgeschlossen.`, 'tool');
        await saveWorkspace();
        continue;
      }

      if (!live.history.length) live.history = [
        { role: 'system', content: 'Du bist ein transparenter Agent in einem persönlichen Workspace. Arbeite nur über die angebotenen Werkzeuge in den App-Daten. Behaupte nie, externe Computer, Dateien, Internet, GitHub oder Prozesse bedient zu haben. Beschreibe einen kurzen Aktionsplan und frage bei Mehrdeutigkeit nach. Schreibende Werkzeuge benötigen Zustimmung, die Oberfläche fragt diese ab. Erzeuge keine internen Gedankengänge; gib nur einen knappen Plan, Status und Ergebnis aus.' },
        { role: 'user', content: live.prompt },
      ];
      callbacks.activity('Modell verarbeitet den Aufgabenstand.');
      const response = await chatWithModel({ providerId, model, history: live.history, tools: declarations });
      rounds += 1;
      if (!response.text && !response.toolCalls?.length) throw new Error('Das Modell hat keine Antwort geliefert.');
      if (response.fallbackFrom) {
        live.journal.push({ id: crypto.randomUUID(), at: now(), kind: 'status', text: `Modell-Fallback: ${response.fallbackFrom.providerId} / ${response.fallbackFrom.model} war nicht verfügbar; diese Runde wurde mit ${response.providerId} / ${response.model} beantwortet.` });
        callbacks.activity(`Fallback-Modell verwendet: ${response.providerId} / ${response.model}.`);
      }
      live.history.push({ role: 'assistant', content: response.text ?? '', toolCalls: response.toolCalls, providerData: response.providerData });
      if (response.toolCalls?.length) {
        live.pendingTools = response.toolCalls.map((call) => ({ callId: call.id, name: call.name, args: call.arguments ?? {}, approved: false }));
        await saveWorkspace();
        continue;
      }
      const text = `${response.fallbackNotice ? `${response.fallbackNotice}\n\n` : ''}${response.text?.trim() || 'Der Agent hat den Lauf abgeschlossen.'}`;
      if (live.status !== 'running') { await saveWorkspace(); return; }
      live.result = text;
      live.status = 'completed';
      checkpoint(live, 'Aufgabe abgeschlossen.', 'status');
      await saveWorkspace();
      callbacks.final(text);
      callbacks.activity('Aufgabe abgeschlossen.');
      return;
    }
    const live = currentTask(taskId);
    if (live.status === 'running') {
      live.status = 'paused';
      checkpoint(live, 'Rundenlimit erreicht. Nach kurzer Prüfung manuell fortsetzen.', 'status');
      await saveWorkspace();
      callbacks.activity('Rundenlimit erreicht. Aufgabe ist sicher pausiert.');
    }
  } catch (error) {
    const live = currentTask(taskId);
    live.status = 'paused';
    live.error = error instanceof Error ? error.message : 'Unbekannter Fehler';
    checkpoint(live, `Pausiert: ${live.error}`, 'error');
    await saveWorkspace();
    callbacks.activity(`Pausiert: ${live.error}`);
  }
}

async function executeTool(taskId: string, name: string, args: Record<string, unknown>, step: number): Promise<unknown> {
  const workspace = getWorkspace();
  const task = currentTask(taskId);
  const textArg = (key: string) => {
    const value = args[key];
    if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`Ungültiger Parameter: ${key}`);
    if (value.length > 12000) throw new Error(`Parameter ${key} ist zu lang.`);
    return value.trim();
  };
  switch (name) {
    case 'list_projects': return workspace.projects.map(({ id, name: title, description }) => ({ id, name: title, description }));
    case 'create_project': {
      const id = `${task.id}-project-${step}`;
      const existing = workspace.projects.find((project) => project.id === id);
      if (existing) return { id, name: existing.name, alreadyCreated: true };
      const project: Project = { id, name: textArg('name'), description: typeof args.description === 'string' ? args.description.slice(0, 2000) : '', documents: [], createdAt: now(), updatedAt: now() };
      workspace.projects.push(project); await saveWorkspace(); return { id, name: project.name };
    }
    case 'update_project': {
      const project = projectById(textArg('projectId')); project.description = textArg('description').slice(0, 2000); project.updatedAt = now(); await saveWorkspace(); return { id: project.id, updated: true };
    }
    case 'list_tasks': return workspace.tasks.filter((item) => !args.projectId || item.projectId === args.projectId).map(({ id, title, status, projectId }) => ({ id, title, status, projectId }));
    case 'create_task': {
      const id = `${task.id}-task-${step}`;
      const existing = workspace.tasks.find((item) => item.id === id);
      if (existing) return { id, title: existing.title, alreadyCreated: true };
      const projectId = typeof args.projectId === 'string' ? args.projectId : task.projectId;
      if (projectId && !workspace.projects.some((project) => project.id === projectId)) throw new Error('Projekt nicht gefunden.');
      const created: Task = { id, title: textArg('title').slice(0, 160), prompt: textArg('prompt').slice(0, 5000), projectId, chatId: null, providerId: getWorkspace().settings.providerId, model: getWorkspace().settings.model, status: 'pending', journal: [], checkpoints: 0, history: [], pendingTools: [], toolIndex: 0, createdAt: now(), updatedAt: now() };
      workspace.tasks.push(created); await saveWorkspace(); return { id, title: created.title, status: created.status };
    }
    case 'update_task_status': {
      const target = workspace.tasks.find((item) => item.id === textArg('taskId'));
      if (!target) throw new Error('Aufgabe nicht gefunden.');
      const status = textArg('status');
      if (!['pending', 'paused', 'cancelled', 'completed'].includes(status)) throw new Error('Dieser Statuswechsel ist nicht erlaubt.');
      target.status = status as Task['status']; target.updatedAt = now(); target.journal.push({ id: crypto.randomUUID(), at: now(), kind: 'status', text: `Status geändert: ${status}` }); await saveWorkspace(); return { id: target.id, status };
    }
    case 'list_project_notes': {
      const project = projectById(textArg('projectId')); return project.documents.map(({ id, name, updatedAt }) => ({ id, name, updatedAt }));
    }
    case 'read_project_note': {
      const project = projectById(textArg('projectId')); const name = textArg('name'); const note = project.documents.find((item) => item.name === name); return note ? { name, content: note.content } : { error: 'Datei nicht gefunden.' };
    }
    case 'write_project_note': {
      const project = projectById(textArg('projectId')); const name = textArg('name');
      if (name.includes('/') || name.includes('\\') || name === '.' || name === '..') throw new Error('Der Dateiname darf keine Pfade enthalten.');
      const content = textArg('content'); const old = project.documents.find((item) => item.name === name);
      if (old) { old.content = content; old.updatedAt = now(); }
      else project.documents.push({ id: `${task.id}-note-${step}`, name, content, updatedAt: now() });
      project.updatedAt = now(); await saveWorkspace(); return { name, saved: true };
    }
    default: throw new Error(`Unbekanntes Werkzeug: ${name}`);
  }
}
