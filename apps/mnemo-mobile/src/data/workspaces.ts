import type { Client } from '@libsql/client/web';
import { getAppKv } from './turso';

export type Workspace = { id: string; name: string };

export const workspaceCacheKey = (database: string) => 'mnemo_workspaces_v2:' + database;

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
  const defaultAliases = new Set<string>();
  if (!cached) entries.set('default', 'Default');
  for (const profile of Array.isArray(data?.workspaces) ? data.workspaces : []) {
    const id = typeof profile?.id === 'string' ? profile.id.trim() : '';
    if (!validId(id)) continue;
    const storage = profile.storage;
    if ((id !== 'default' && profile.archivedAt) || hidden.has(id) || storage?.mode === 'sqlite') {
      hidden.add(id);
      continue;
    }
    const name = typeof profile.name === 'string' ? profile.name.trim() : '';
    const label = name && name.length <= (cached ? 512 : 128) ? name : id;
    // Desktop storeResolver uses tenant "default" in a dedicated remote store.
    // Never offer its profile ID as a separate notebook, even if old rows exist.
    if (storage?.mode === 'remote') {
      hidden.add(id);
      if (database && databaseKey(storage.tursoUrl || storage.libsqlUrl) === database) {
        defaultAliases.add(label);
      }
      continue;
    }
    entries.set(id, label);
  }
  if (defaultAliases.size) {
    const original = entries.get('default');
    const labels = new Set<string>();
    if (!hidden.has('default') && original && original !== 'Default') labels.add(original);
    for (const alias of defaultAliases) labels.add(alias);
    entries.set('default', [...labels].join(' / '));
    hidden.delete('default');
  }
  for (const id of tenants) {
    if (validId(id) && !entries.has(id)) entries.set(id, id);
  }
  return Array.from(entries, ([id, name]) => ({ id, name })).filter(row => !hidden.has(row.id));
}

export async function discoverWorkspaces(client: Client, database: string, manualId?: string): Promise<Workspace[]> {
  const raw = await getAppKv(client, 'workspace_profiles').catch(error => {
    // A failed profile read must not resurrect archived workspaces from the notes table.
    if (/no such table:\s*app_kv/i.test(String(error))) return null;
    throw error;
  });
  const result = await client.execute('SELECT DISTINCT tenant_id FROM notes ORDER BY tenant_id');
  return workspaceList(raw, [manualId, ...result.rows.map(row => row['tenant_id'])], database);
}
