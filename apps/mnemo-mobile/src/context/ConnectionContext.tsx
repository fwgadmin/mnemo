import type { DatabaseClient as Client } from '../data/database';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { InteractionManager } from 'react-native';
import { createTursoClient } from '../data/turso';
import { databaseKey, workspaceCacheKey } from '../data/workspaces';
import { useWorkspaces, type RemoteNotebook } from '../hooks/useWorkspaces';
import { useNetworkOnline } from '../hooks/useNetworkOnline';
import { runFlushOutbox } from '../sync/persist';
import {
  clearConnection, configuredWorkspace, loadConnection, saveConnection, saveWorkspace, usingDeviceNotes,
  type StoredConnection,
} from '../storage/connectionCredentials';
import { kvRemoveItem } from '../storage/asyncStorageSafe';

type ConnectionState = {
  client: Client | null;
  tenantId: string;
  configured: boolean;
  bootstrapping: boolean;
  lastError: string | null;
  isOnline: boolean;
};

type ConnectionContextValue = ConnectionState & ReturnType<typeof useWorkspaces> & {
  workspaceKey: string;
  hasConnection: boolean;
  switchWorkspace: (id: string | null) => Promise<void>;
  refreshClient: () => Promise<void>;
  applyCredentials: (c: StoredConnection) => Promise<void>;
  clearCredentials: () => Promise<void>;
  flushSync: () => Promise<{ ok: number; failed: number } | null>;
};

const ConnectionContext = createContext<ConnectionContextValue | null>(null);

export function ConnectionProvider({ children }: { children: React.ReactNode }) {
  const [remote, setRemote] = useState<RemoteNotebook | null>(null);
  const client = remote && !remote.device ? remote.client : null;
  const tenantId = client && remote ? remote.tenantId : 'default';
  const [bootstrapping, setBootstrapping] = useState(true);
  const [lastError, setLastError] = useState<string | null>(null);
  const isOnline = useNetworkOnline();
  const { workspaces, workspaceStatus, refreshWorkspaces } = useWorkspaces(remote, isOnline);

  // Both tab pickers share this guard, including while a modal is being dismissed.
  const switching = useRef(false);
  const switchWorkspace = useCallback(async (id: string | null) => {
    if (switching.current || !remote || (id !== null && !workspaces.some(row => row.id === id))) return;
    switching.current = true;
    try {
      await saveWorkspace(id);
      setRemote(current => current?.client === remote.client
        ? { ...current, tenantId: id ?? current.tenantId, device: id === null }
        : current);
    } finally {
      switching.current = false;
    }
  }, [remote, workspaces]);

  const refreshClient = useCallback(async () => {
    setLastError(null);
    const [stored, device] = await Promise.all([loadConnection(), usingDeviceNotes()]);
    if (!stored) {
      setRemote(null);
      return;
    }
    try {
      const c = createTursoClient(stored.url, stored.token);
      const manualId = await configuredWorkspace(stored.tenantId);
      setRemote({ client: c, database: databaseKey(stored.url), tenantId: stored.tenantId, manualId, device });
    } catch (e) {
      setRemote(null);
      setLastError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const applyCredentials = useCallback(async (c: StoredConnection) => {
    const next = createTursoClient(c.url, c.token);
    await next.execute({
      sql: 'SELECT id, kind FROM notes WHERE tenant_id = ? LIMIT 1',
      args: [c.tenantId],
    });
    await saveConnection(c);
    setRemote({ client: next, database: databaseKey(c.url), tenantId: c.tenantId, manualId: c.tenantId, device: false });
    setLastError(null);
  }, []);

  const clearCredentials = useCallback(async () => {
    await clearConnection();
    if (remote?.database) await kvRemoveItem(workspaceCacheKey(remote.database));
    setRemote(null);
    setLastError(null);
  }, [remote]);

  useEffect(() => {
    let cancelled = false;
    const bootstrapTimeoutMs = 15000;
    const task = InteractionManager.runAfterInteractions(() => {
      void (async () => {
        try {
          await Promise.race([
            refreshClient(),
            new Promise<void>((_, reject) =>
              setTimeout(() => reject(new Error('Connection bootstrap timeout')), bootstrapTimeoutMs),
            ),
          ]);
        } catch {
          // Stale storage / SecureStore hang — still show UI
        } finally {
          if (!cancelled) setBootstrapping(false);
        }
      })();
    });
    return () => {
      cancelled = true;
      task.cancel();
    };
  }, [refreshClient]);

  const flushSync = useCallback(async () => {
    if (!client) return null;
    return runFlushOutbox(client, tenantId);
  }, [client, tenantId]);

  useEffect(() => {
    if (!client || !isOnline) return;
    void runFlushOutbox(client, tenantId).catch(() => {});
  }, [client, tenantId, isOnline]);

  const value = useMemo<ConnectionContextValue>(
    () => ({
      client,
      tenantId,
      configured: !!client,
      hasConnection: !!remote,
      workspaceKey: client ? JSON.stringify([remote?.database, tenantId]) : 'device',
      switchWorkspace,
      workspaces,
      workspaceStatus,
      refreshWorkspaces,
      bootstrapping,
      lastError,
      isOnline,
      refreshClient,
      applyCredentials,
      clearCredentials,
      flushSync,
    }),
    [client, tenantId, bootstrapping, lastError, isOnline, refreshClient, applyCredentials, clearCredentials, flushSync,
      remote, switchWorkspace, workspaces, workspaceStatus, refreshWorkspaces],
  );

  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
}

export function useConnection(): ConnectionContextValue {
  const ctx = useContext(ConnectionContext);
  if (!ctx) throw new Error('useConnection must be used within ConnectionProvider');
  return ctx;
}
