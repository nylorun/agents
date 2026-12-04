/** Optional public reads shared by Studio, CLI and custom clients. */
import {
  SessionPageV19Schema,
  type SessionListItemV19,
  type SessionPageV19,
} from "@nylorun/core/contracts";
import type { Transport } from "./http.js";
export type SessionPageOptions = {
  /** The agent's name the sessions run. */
  agent?: string;
  /** The workspace they run in. */
  workspace?: string;
  status?: SessionListItemV19["status"];
  ownerUserId?: string;
  /** Every one of these metadata entries. */
  metadata?: Readonly<Record<string, string>>;
  limit?: number;
  cursor?: string;
  signal?: AbortSignal;
};
export class SessionsReadClient {
  constructor(private readonly transport: Transport) {}
  async page(options: SessionPageOptions = {}): Promise<SessionPageV19> {
    await this.transport.requireFeature("session-reads", options.signal);
    const { signal, metadata, ...filters } = options;
    const query = new URLSearchParams({ limit: String(options.limit ?? 50) });
    for (const [key, value] of Object.entries(filters))
      if (value !== undefined) query.set(key, String(value));
    for (const [key, value] of Object.entries(metadata ?? {})) query.set(`metadata.${key}`, value);
    return SessionPageV19Schema.parse(
      await this.transport.json(`/v1/sessions?${query}`, "GET", undefined, signal),
    );
  }
}
