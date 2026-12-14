import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { extractWikilinks } from '../lib/wikilinks';
import { snippetForSearchResult } from '../lib/searchQuery';
import type { Note, NoteListItem, SearchResult } from '../types';

// Device notes never enter the remote cache or sync outbox.
let opening: Promise<SQLiteDatabase> | undefined;
async function connect() {
  const db = await openDatabaseAsync('mnemo-device.db');
  await db.execAsync(
    'CREATE TABLE IF NOT EXISTS notes (ref INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL)',
  );
  return db;
}

function database() {
  return opening ??= connect().catch(error => {
    opening = undefined;
    throw error;
  });
}

type Row = { ref: number; data: string };
function unpack(row: Row): Note {
  return { ...JSON.parse(row.data), ref: row.ref };
}

export async function create(note: Note) {
  const db = await database();
  const result = await db.runAsync('INSERT INTO notes (id, data) VALUES (?, ?)', note.id, JSON.stringify(note));
  return { ...note, ref: result.lastInsertRowId };
}

/** Import v1 unsent edits once. Repeating recovery cannot overwrite an edited copy. */
export async function recover(note: Note) {
  const db = await database();
  await db.runAsync('INSERT OR IGNORE INTO notes (id, data) VALUES (?, ?)', note.id, JSON.stringify(note));
}

export async function update(note: Note) {
  const db = await database();
  const result = await db.runAsync('UPDATE notes SET data = ? WHERE id = ?', JSON.stringify(note), note.id);
  if (!result.changes) throw new Error('Note no longer exists');
  return note;
}

export async function remove(id: string) {
  const db = await database();
  await db.runAsync('DELETE FROM notes WHERE id = ?', id);
}

export async function read(id: string) {
  const db = await database();
  const row = await db.getFirstAsync<Row>('SELECT ref, data FROM notes WHERE id = ?', id);
  return row ? unpack(row) : null;
}

function summary({ id, ref, title, body, tags, created, modified, hideHeader }: Note): NoteListItem {
  return { id, ref, title, tags, created, modified, hideHeader, snippet: body.slice(0, 120) };
}

async function all() {
  const db = await database();
  const rows = await db.getAllAsync<Row>('SELECT ref, data FROM notes ORDER BY ref DESC');
  return rows.map(unpack).sort((a, b) => b.modified.localeCompare(a.modified));
}

export async function list() {
  return (await all()).map(summary);
}

export async function resolve(title: string) {
  return (await list()).find(note => note.title === title)?.id ?? null;
}

export async function backlinks(target: Note) {
  return (await all()).filter(note =>
    note.id !== target.id && extractWikilinks(note.body).includes(target.title),
  ).map(summary);
}

export async function search(query: string): Promise<SearchResult[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return (await all()).filter(note =>
    [note.title, note.body, ...note.tags].some(value => value.toLowerCase().includes(q)),
  ).map((note, rank) => ({
    ...summary(note), rank, snippet: snippetForSearchResult(note.title, note.body, query),
  }));
}
