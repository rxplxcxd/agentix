export type Message = { id: string; role: 'user' | 'assistant'; text: string; createdAt: string };
export type ProjectDocument = { id: string; name: string; content: string; updatedAt: string };
export type Project = { id: string; name: string; description: string; documents: ProjectDocument[]; createdAt: string; updatedAt: string };
export type Chat = { id: string; title: string; projectId: string | null; messages: Message[]; archived: boolean; createdAt: string; updatedAt: string };
export type TaskStatus = 'pending' | 'running' | 'waiting' | 'paused' | 'failed' | 'completed' | 'cancelled';
export type JournalEntry = { id: string; at: string; kind: 'status' | 'tool' | 'checkpoint' | 'error'; text: string };
export type PendingTool = { callId: string; name: string; args: Record<string, unknown>; approved: boolean };
export type Task = {
  id: string; title: string; prompt: string; projectId: string | null; chatId: string | null; providerId: string; model: string; status: TaskStatus;
  journal: JournalEntry[]; checkpoints: number; history: unknown[]; pendingTools: PendingTool[];
  toolIndex: number; createdAt: string; updatedAt: string; error?: string; result?: string;
};
export type Workspace = {
  schemaVersion: 1;
  projects: Project[];
  chats: Chat[];
  tasks: Task[];
  settings: { providerId: string; model: string };
  updatedAt: string;
};

export const EMPTY_WORKSPACE = (): Workspace => ({
  schemaVersion: 1, projects: [], chats: [], tasks: [], settings: { providerId: '', model: '' }, updatedAt: new Date().toISOString(),
});

export const now = () => new Date().toISOString();
export const makeId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;
