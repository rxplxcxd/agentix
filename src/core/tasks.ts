import type { TaskNode, TaskStatus } from './types';

/** Erlaubte Statusübergänge der Task-Statusmaschine. */
export const TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  pending: ['ready', 'cancelled', 'paused', 'running'],
  ready: ['running', 'paused', 'cancelled', 'pending'],
  running: ['waiting', 'paused', 'failed', 'completed', 'cancelled', 'ready'],
  waiting: ['running', 'paused', 'cancelled', 'failed', 'ready'],
  paused: ['ready', 'running', 'cancelled'],
  failed: ['ready', 'cancelled'],
  completed: [],
  cancelled: [],
};

export function canTransition(from: TaskStatus, to: TaskStatus) { return from === to || TRANSITIONS[from].includes(to); }

export function assertTransition(from: TaskStatus, to: TaskStatus) {
  if (!canTransition(from, to)) throw new Error(`Ungültiger Statuswechsel ${from} → ${to}.`);
}

export const TERMINAL: TaskStatus[] = ['completed', 'cancelled'];
export const isTerminal = (status: TaskStatus) => TERMINAL.includes(status);

/** Aufgaben, deren Abhängigkeiten erfüllt sind – sortiert nach Priorität (1 = höchste) und Reihenfolge. */
export function readyTasks(tasks: TaskNode[]): TaskNode[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const hasOpenChildren = (id: string) => tasks.some((task) => task.parentId === id && !isTerminal(task.status));
  return tasks
    .filter((task) => (task.status === 'pending' || task.status === 'ready'))
    .filter((task) => task.dependsOn.every((dep) => byId.get(dep)?.status === 'completed' || !byId.has(dep)))
    .filter((task) => !hasOpenChildren(task.id))
    .sort((a, b) => a.priority - b.priority || a.order - b.order || a.createdAt.localeCompare(b.createdAt));
}

/** Blockierte Aufgaben: Abhängigkeit ist fehlgeschlagen oder abgebrochen. */
export function blockedTasks(tasks: TaskNode[]): TaskNode[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return tasks.filter((task) => !isTerminal(task.status) && task.dependsOn.some((dep) => ['failed', 'cancelled'].includes(byId.get(dep)?.status ?? '')));
}

export interface TaskTreeNode { task: TaskNode; children: TaskTreeNode[] }
export function buildTree(tasks: TaskNode[]): TaskTreeNode[] {
  const nodes = new Map(tasks.map((task) => [task.id, { task, children: [] as TaskTreeNode[] }]));
  const roots: TaskTreeNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.task.parentId ? nodes.get(node.task.parentId) : null;
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list: TaskTreeNode[]) => { list.sort((a, b) => a.task.order - b.task.order || a.task.createdAt.localeCompare(b.task.createdAt)); list.forEach((node) => sort(node.children)); };
  sort(roots);
  return roots;
}

/**
 * Fortschritt ausschließlich aus tatsächlichen Statuswerten der Blattaufgaben.
 * Abgebrochene Aufgaben zählen nicht zur Gesamtmenge. Ohne Aufgaben: null (kein Fake-Fortschritt).
 */
export function progressOf(tasks: TaskNode[], rootId: string | null = null): { done: number; total: number; ratio: number | null; failed: number; running: number } {
  const children = (id: string | null) => tasks.filter((task) => task.parentId === id);
  const leaves: TaskNode[] = [];
  const walk = (id: string | null) => {
    for (const child of children(id)) {
      if (tasks.some((task) => task.parentId === child.id)) walk(child.id); else leaves.push(child);
    }
  };
  if (rootId) {
    const root = tasks.find((task) => task.id === rootId);
    if (root && !tasks.some((task) => task.parentId === rootId)) leaves.push(root); else walk(rootId);
  } else walk(null);
  const counted = leaves.filter((task) => task.status !== 'cancelled');
  const done = counted.filter((task) => task.status === 'completed').length;
  return { done, total: counted.length, ratio: counted.length ? done / counted.length : null, failed: counted.filter((task) => task.status === 'failed').length, running: counted.filter((task) => task.status === 'running').length };
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  pending: 'Ausstehend', ready: 'Bereit', running: 'Läuft', waiting: 'Wartet', paused: 'Pausiert', failed: 'Fehlgeschlagen', completed: 'Abgeschlossen', cancelled: 'Abgebrochen',
};
