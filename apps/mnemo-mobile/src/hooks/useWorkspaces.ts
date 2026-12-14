import type { DatabaseClient as Client } from '../data/database';
import { useCallback, useEffect, useState } from 'react';
import { discoverWorkspaces, workspaceCacheKey, workspaceList, type Workspace } from '../data/workspaces';
import { kvGetItem, kvSetItem } from '../storage/asyncStorageSafe';

export type RemoteNotebook = { client: Client; database: string; tenantId: string; manualId: string; device: boolean };

export function useWorkspaces(remote: RemoteNotebook | null, online: boolean) {
  const client = remote?.client;
  const database = remote?.database;
  const manualId = remote?.manualId;
  const [revision, setRevision] = useState(0);
  const [listing, setListing] = useState<{ client: Client; rows: Workspace[] }>();
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('ready');
  const refreshWorkspaces = useCallback(() => setRevision(n => n + 1), []);

  useEffect(() => {
    if (!client) {
      setListing(undefined);
      setStatus('ready');
      return;
    }
    let stale = false;
    const cacheKey = workspaceCacheKey(database ?? '');
    async function load(current: Client) {
      setStatus('loading');
      if (database) {
        const cached = await kvGetItem(cacheKey);
        if (stale) return;
        if (cached) {
          try {
            if (JSON.parse(cached)?.manualId === manualId) {
              setListing({ client: current, rows: workspaceList(cached, [], database, true) });
            }
          } catch {
            // Replace malformed cache entries on the next successful read.
          }
        }
      }
      if (!online) {
        setStatus('ready');
        return;
      }
      try {
        const rows = await discoverWorkspaces(current, database ?? '', manualId);
        if (stale) return;
        setListing({ client: current, rows });
        setStatus('ready');
        if (database) void kvSetItem(cacheKey, JSON.stringify({ workspaces: rows, manualId }));
      } catch {
        if (!stale) setStatus('error');
      }
    }
    void load(client);
    return () => { stale = true; };
  }, [client, database, manualId, online, revision]);

  const rows = listing && listing.client === client ? listing.rows : null;
  const saved = remote?.tenantId;
  const workspaces = rows ?? (saved ? [{ id: saved, name: saved === 'default' ? 'Default' : saved }] : []);
  return { workspaces, workspaceStatus: status, refreshWorkspaces };
}
