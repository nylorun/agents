import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { newSessionState, sessionHref } from "@/session-open";
import { sessionPath } from "@/session-list";

/**
 * Starts a new session on `agent` (`name` or `name@n`, protocol 19): a new session id, opened
 * with Studio's own New session state, so the session page creates it
 * (`PUT /v1/sessions/{id} { agent, workspace }`). With `workspace` the session runs there: its
 * sandbox and its vault's credentials; without one it gets a workspace of its own. The session
 * pins the agent version.
 */
export function useStartSession(): (target: { agent: string; workspace?: string }) => void {
  const navigate = useNavigate();
  return useCallback(
    (target: { agent: string; workspace?: string }) => {
      const id = crypto.randomUUID();
      void navigate(target.workspace === undefined ? sessionHref(id) : sessionPath(target.workspace, id), {
        state: newSessionState(target.agent),
      });
    },
    [navigate],
  );
}
