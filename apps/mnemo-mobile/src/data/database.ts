import type { Client } from '@libsql/client/web';

// Keep the identity on the original client so late responses cannot use the
// current screen's connection. No auth material belongs in storage keys.
export type DatabaseClient = Client & { readonly databaseId: string };

export function databaseKey(url: string): string {
  try {
    const parsed = new URL(url.trim());
    if (!['https:', 'libsql:', 'http:'].includes(parsed.protocol) || !parsed.hostname) return '';
    const plain = parsed.protocol === 'http:' ||
      (parsed.protocol === 'libsql:' && parsed.searchParams.get('tls') === '0');
    const port = parsed.port && parsed.port !== (plain ? '80' : '443') ? ':' + parsed.port : '';
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return (plain ? 'http://' : '') + parsed.hostname.toLowerCase() + port + path;
  } catch {
    return '';
  }
}

export function bindDatabase(client: Client, url: string): DatabaseClient {
  const databaseId = databaseKey(url);
  if (!databaseId) throw new Error('Enter a valid Turso or libSQL database URL.');
  Object.defineProperty(client, 'databaseId', { value: databaseId });
  return client as DatabaseClient;
}

export function storageKey(client: DatabaseClient, kind: string, ...parts: string[]): string {
  if (!client.databaseId) throw new Error('Missing database identity');
  return 'mnemo_v2_' + JSON.stringify([client.databaseId, kind, ...parts]);
}
