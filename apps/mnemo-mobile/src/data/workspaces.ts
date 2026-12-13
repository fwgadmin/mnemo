import type { Client } from '@libsql/client/web';
import { getAppKv } from './turso';

export type Workspace = { id: string; name: string };

export function databaseKey(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.host.toLowerCase() + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
}

// Desktop profiles include empty workspaces. Older databases may have only tenant IDs.
export function workspaceList(raw: string | null, tenants: unknown[], database: string, cached = false): Workspace[] {
  const data = raw ? JSON.parse(raw) : {};
  const hidden = new Set<string>(Array.isArray(data?.deletedWorkspaceIds) ? data.deletedWorkspaceIds : []);
  hidden.delete('default');
  const entries = new Map<string, string>();
  if (!cached) entries.set('default', 'Default');
  for (const profile of Array.isArray(data?.workspaces) ? data.workspaces : []) {
    const id = typeof profile?.id === 'string' ? profile.id.trim() : '';
    if (!validId(id)) continue;
    const storage = profile.storage;
    const otherDatabase = storage?.mode === 'remote' &&
      (!database || databaseKey(storage.tursoUrl || storage.libsqlUrl) !== database);
    if ((id !== 'default' && profile.archivedAt) || storage?.mode === 'sqlite' || otherDatabase) {
      hidden.add(id);
      continue;
    }
    const name = typeof profile.name === 'string' ? profile.name.trim() : '';
    entries.set(id, name && name.length <= 128 ? name : id);
  }
  for (const id of tenants) {
    if (validId(id) && !entries.has(id)) entries.set(id, id);
  }
  return Array.from(entries, ([id, name]) => ({ id, name })).filter(row => !hidden.has(row.id));
}

export async function discoverWorkspaces(client: Client, database: string): Promise<Workspace[]> {
  const raw = await getAppKv(client, 'workspace_profiles').catch(error => {
    // A failed profile read must not resurrect archived workspaces from the notes table.
    if (/no such table:\s*app_kv/i.test(String(error))) return null;
    throw error;
  });
  const result = await client.execute('SELECT DISTINCT tenant_id FROM notes ORDER BY tenant_id');
  return workspaceList(raw, result.rows.map(row => row['tenant_id']), database);
}
