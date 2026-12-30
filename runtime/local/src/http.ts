/** The local Runtime's HTTP API, on this computer alone and behind one key. */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { GitRepositorySchema, MAX_REPOSITORIES } from "@nylorun/core/folder";
import { agentFolders, loadAgent } from "./agent.js";
import type { ComputerImages } from "./computer.js";
import type { Files } from "./files.js";
import type { SessionLog } from "./log.js";
import { mergeRepositories } from "./repositories.js";
import type { Runtime } from "./runtime.js";
import { LocalError } from "./settings.js";

const text = z.string().min(1);
const Create = z.strictObject({
  /** An agent of the project, by name, or `folder`, any agent folder of this computer. */
  agent: text.optional(),
  folder: text.optional(),
  message: text,
  model: text.optional(),
  workspace: text.optional(),
  ports: z.array(z.number().int().min(1).max(65535)).optional(),
  repositories: z.array(GitRepositorySchema).max(MAX_REPOSITORIES).optional(),
});
const Message = z.strictObject({ message: text });
const Answer = z.strictObject({ id: text, approved: z.boolean(), always: z.boolean().optional() });
const Prefetch = z.strictObject({ image: text });

/** The last answer the agent gave: its text, or as JSON what its output schema asks for. */
export function answerOf(log: SessionLog): string | undefined {
  const last = log.state.transcript.findLast((entry) => entry.kind === "candidate");
  const words = last?.candidate.output.flatMap((part: { type: string; text?: string; value?: unknown }) => (part.type === "text" ? [part.text!] : part.type === "json" ? [JSON.stringify(part.value)] : []));
  return words?.length ? words.join("") : undefined;
}

export function sessionView(runtime: Runtime, log: SessionLog) {
  const { agent, folder, version, title, model, workspace, createdAt, asks, last, inbox, ports, environment, repositories } = log.state;
  const status = asks.length > 0 ? "waiting" : runtime.running(log) ? "running" : last?.status === "failed" ? "failed" : "idle";
  const merged = mergeRepositories(environment.repositories, repositories);
  return { id: log.id, agent, folder, version, title, model, workspace, ports, repositories: merged, createdAt, status, asks, queued: inbox.length, ...(last ? { last } : {}), answer: answerOf(log) };
}

export function api(runtime: Runtime, files: Files, project: string | undefined, key: string, images?: ComputerImages): Hono {
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof LocalError) return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: error instanceof z.ZodError ? z.prettifyError(error) : "The body is not JSON" }, 400);
    console.error(error);
    return c.json({ error: error.message }, 500);
  });
  // A page needs the key to call it, whatever its origin.
  app.use("/v1/*", cors({ origin: "*", allowHeaders: ["authorization", "content-type"], allowMethods: ["GET", "POST", "DELETE"] }));
  const expected = Buffer.from(`Bearer ${key}`);
  app.use("/v1/*", async (c, next) => {
    const given = Buffer.from(c.req.header("authorization") ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return c.json({ error: "The key is missing or wrong" }, 401);
    return next();
  });

  const folders = () => (project === undefined ? new Map<string, string>() : agentFolders(project));
  const described = async (folder: string) => {
    try {
      const { name, description, model, environment, rules, version } = await loadAgent(folder);
      return { name, folder, description, model, environment, rules, version };
    } catch (error) {
      if (!(error instanceof LocalError)) throw error;
      return { name: folder.split(/[\\/]/).at(-1)!, folder, problem: error.message };
    }
  };
  app.get("/v1/agents", async (c) => {
    // `folder` asks about one agent folder anywhere on this computer.
    const one = c.req.query("folder");
    return c.json({ agents: await Promise.all((one ? [one] : [...folders().values()]).map(described)) });
  });
  app.get("/v1/computers/images", async (c) =>
    c.json(images ? await images.list() : { images: [], prefetches: [] }),
  );
  app.post("/v1/computers/prefetch", async (c) => {
    if (!images) throw new LocalError(400, "Image prefetch is not configured");
    const { image } = Prefetch.parse(await c.req.json());
    const result = await images.prefetch(image);
    return c.json(result, result.cached ? 200 : 202);
  });
  app.delete("/v1/computers/images", async (c) =>
    c.json(images ? await images.clear() : { removed: 0 }),
  );
  app.get("/v1/sessions", (c) =>
    c.json({ sessions: runtime.sessions().map((log) => sessionView(runtime, log)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }),
  );
  app.post("/v1/sessions", async (c) => {
    const { agent, folder: given, ...input } = Create.parse(await c.req.json());
    const folder = given ?? (agent === undefined ? undefined : folders().get(agent));
    if (!folder) throw new LocalError(400, agent ? `No agent ${agent} in this project` : "Name the agent, or its folder");
    return c.json(sessionView(runtime, await runtime.create({ folder, ...input })), 201);
  });
  const session = (c: { req: { param(name: "id"): string } }) => runtime.find(c.req.param("id"));
  app.get("/v1/sessions/:id", (c) => c.json(sessionView(runtime, session(c))));
  app.delete("/v1/sessions/:id", async (c) => {
    await runtime.remove(session(c));
    return c.body(null, 204);
  });
  app.post("/v1/sessions/:id/messages", async (c) => {
    await runtime.message(session(c), Message.parse(await c.req.json()).message);
    return c.json(sessionView(runtime, session(c)), 202);
  });
  app.post("/v1/sessions/:id/answers", async (c) => {
    const { id, approved, always } = Answer.parse(await c.req.json());
    await runtime.answer(session(c), id, approved, always);
    return c.json(sessionView(runtime, session(c)), 202);
  });
  app.post("/v1/sessions/:id/cancel", async (c) => {
    await runtime.cancel(session(c));
    return c.json(sessionView(runtime, session(c)), 202);
  });
  /** Every event from `after` on, then each new one, as it is saved. */
  app.get("/v1/sessions/:id/events", (c) => {
    const log = session(c);
    const from = Number(c.req.header("last-event-id") ?? c.req.query("after") ?? -1) + 1;
    return streamSSE(c, async (stream) => {
      const gone = new AbortController();
      stream.onAbort(() => gone.abort());
      for await (const { seq, event } of log.follow(from, gone.signal)) {
        if (gone.signal.aborted) return;
        await stream.writeSSE({ id: String(seq), data: JSON.stringify(event) });
      }
    });
  });
  app.get("/v1/sessions/:id/files/:file", async (c) => {
    const { artifact, bytes } = await files.open(c.req.param("file"), undefined, session(c).id);
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": artifact.contentType,
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(artifact.name)}`,
      "x-content-type-options": "nosniff",
    });
  });
  return app;
}

export const newKey = (): string => randomBytes(24).toString("base64url");

/** Listens on 127.0.0.1 and answers the port. */
export function listen(app: Hono, port: number): Promise<{ port: number; close(): void }> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, (info) => resolve({ port: info.port, close: () => (server.close(), "closeAllConnections" in server && server.closeAllConnections()) }));
    server.on("error", reject);
  });
}
