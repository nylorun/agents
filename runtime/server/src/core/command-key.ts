/** The `commands` document key of a session command's idempotency key (`tenant/commands.ts`). */
export function commandKey(sessionId: string, idempotencyKey: string): string {
  return JSON.stringify([sessionId, idempotencyKey]);
}
