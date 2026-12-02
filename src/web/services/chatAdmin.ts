/** Chats endgültig löschen: Nachrichten (Unterkollektion) in Blöcken, danach das Chat-Dokument. Aufträge bleiben. */
import type { ChatMessage } from '../../core/types';
import { db } from '../state';

export async function deleteChat(chatId: string): Promise<{ messages: number }> {
  const store = db.value;
  if (!store) throw new Error('Keine Datenbank verbunden.');
  let deleted = 0;
  // Firestore löscht Unterkollektionen nicht automatisch – Nachrichten selbst entfernen (max. 400 je Schreibvorgang).
  for (let round = 0; round < 50; round += 1) {
    const rows = await store.query<ChatMessage>(`chats/${chatId}/messages`, { limit: 400 });
    if (!rows.length) break;
    await store.batch(rows.map((row) => ({ type: 'delete' as const, path: `chats/${chatId}/messages/${row.id}` })));
    deleted += rows.length;
    if (rows.length < 400) break;
  }
  await store.delete(`chats/${chatId}`);
  return { messages: deleted };
}
