/** A local edit must win over the revision it replaced, even with clock skew. */
export function nextRevision(previous: string): string {
  const time = Date.parse(previous);
  const now = Date.now();
  return new Date(Number.isFinite(time) && time >= now ? time + 1 : now).toISOString();
}
