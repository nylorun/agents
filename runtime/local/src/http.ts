/** The Runtime API of this computer, on 127.0.0.1 alone and behind one key. */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { AnswerSchema, FinishRunSchema, HostSettingsSchema, NewComputerSchema, SavePluginSchema, SaveTaskSchema, StartRunSchema } from "@nylorun/core/runtime-api";
import type { Computers } from "./computers.js";
import { serveExec, type ExecTarget } from "./exec.js";
import type { Folders } from "./folders.js";
import type { HostState } from "./host.js";
import type { Images } from "./images.js";
import type { Providers } from "./providers.js";
import type { Runs } from "./runs.js";
import { LocalError } from "./settings.js";

const MessageSchema = z.strictObject({ message: z.string().min(1) });

export interface Parts {
  readonly computers: Computers;
  readonly folders: Folders;
  readonly runs: Runs;
  readonly images: Images;
  readonly providers: Providers;
  readonly host: HostState;
}

const same = (key: string) => {
  const expected = Buffer.from(key);
  return (given: string) => Buffer.byteLength(given) === expected.length && timingSafeEqual(Buffer.from(given), expected);
};

export function api({ computers, folders, runs, images, providers, host }: Parts, key: string): Hono {
  const app = new Hono().basePath("/v1");
  app.onError((error, c) => {
    if (error instanceof LocalError) return c.json({ error: error.message, ...(error.needs ? { needs: error.needs } : {}) }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: error instanceof z.ZodError ? z.prettifyError(error) : "The body is not JSON" }, 400);
    console.error(error);
    return c.json({ error: error.message }, 500);
  });
  // A page needs the key to call it, whatever its origin.
  app.use("*", cors({ origin: "*", allowHeaders: ["authorization", "content-type"], allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"] }));
  const allowed = same(`Bearer ${key}`);
  app.use("*", async (c, next) => (allowed(c.req.header("authorization") ?? "") ? next() : c.json({ error: "The key is missing or wrong" }, 401)));
  const body = async <T>(c: Context, schema: z.ZodType<T>): Promise<T> => schema.parse(await c.req.json());
  const name = (c: Context) => c.req.param("name")!;
  const id = (c: Context) => c.req.param("id")!;

  app.get("/computers", (c) => c.json(computers.list()));
  app.post("/computers", async (c) => {
    const { name, by, environment, idleStop } = await body(c, NewComputerSchema);
    const made = computers.make({ ...(name ? { name } : {}), ...(by ? { by } : {}), ...(environment ? { environment } : {}), ...(idleStop ? { idleStop } : {}) });
    return c.json(computers.start(made.name), 201);
  });
  app.post("/computers/:name/stop", async (c) => {
    const { run } = computers.find(name(c));
    // A run can't go on without its computer.
    if (run !== undefined && ["running", "queued"].includes((await runs.get(run)).status)) await runs.stop(run);
    return c.json(await computers.stop(name(c)));
  });
  app.delete("/computers/:name", async (c) => {
    const { run } = computers.find(name(c));
    await (run === undefined ? computers.delete(name(c)) : runs.clear(run));
    return c.body(null, 204);
  });

  const task = async (name: string) => ({ ...(await folders.tasks.open(name)), needs: await runs.needsOfTask(name) });
  app.get("/tasks", async (c) => c.json(await folders.tasks.list()));
  app.get("/tasks/:name", async (c) => c.json(await task(name(c))));
  app.put("/tasks/:name", async (c) => {
    folders.tasks.save(name(c), await body(c, SaveTaskSchema));
    return c.json(await task(name(c)));
  });
  app.delete("/tasks/:name", (c) => (folders.tasks.delete(name(c)), c.body(null, 204)));

  app.get("/runs", (c) => c.json(runs.list()));
  app.post("/runs", async (c) => c.json(await runs.start(await body(c, StartRunSchema)), 201));
  app.get("/runs/:id", async (c) => c.json(await runs.get(id(c))));
  app.delete("/runs/:id", async (c) => (await runs.delete(id(c)), c.body(null, 204)));
  app.post("/runs/:id/messages", async (c) => c.json(await runs.message(id(c), (await body(c, MessageSchema)).message)));
  app.post("/runs/:id/answers", async (c) => {
    const { id: effect, approved, always } = await body(c, AnswerSchema);
    return c.json(await runs.answer(id(c), effect, approved, always));
  });
  app.post("/runs/:id/stop", async (c) => c.json(await runs.stop(id(c))));
  app.post("/runs/:id/finish", async (c) => c.json(await runs.finish(id(c), await body(c, FinishRunSchema))));
  app.post("/runs/:id/apply", async (c) => c.json({ applied: await runs.apply(id(c)) }));
  /** Every event after `after`, then each new one, as it is saved. */
  app.get("/runs/:id/events", async (c) => {
    const log = await runs.open(id(c));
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
  app.get("/runs/:id/files/:file", async (c) => {
    const { artifact, bytes } = await runs.file(id(c), c.req.param("file"));
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": artifact.contentType,
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(artifact.name)}`,
      "x-content-type-options": "nosniff",
    });
  });

  app.get("/images", async (c) => c.json(await images.list()));
  app.put("/images/:name", async (c) => c.json(await images.download(name(c)), 202));
  app.delete("/images/:name", async (c) => (await images.remove(name(c)), c.body(null, 204)));
  app.get("/plugins", (c) => c.json(folders.plugins.list()));
  app.get("/plugins/:name", (c) => c.json(folders.plugins.open(name(c))));
  app.put("/plugins/:name", async (c) => c.json(folders.plugins.open(folders.plugins.save(name(c), await body(c, SavePluginSchema)))));
  app.delete("/plugins/:name", (c) => (folders.plugins.delete(name(c)), c.body(null, 204)));
  app.get("/host", async (c) => c.json(await host.get()));
  app.patch("/host", async (c) => c.json(await host.change(await body(c, HostSettingsSchema))));
  app.get("/models", async (c) => c.json(await providers.list()));
  return app;
}

/** The computer `name` for a command: a person's own, or, by its number, a run's. */
const targetOf = ({ computers, runs }: Parts) => async (name: string): Promise<ExecTarget> => {
  const run = /^\d+$/.test(name) ? name : computers.find(name).run?.toString();
  if (run !== undefined) return { ...(await runs.machine(run)), place: await runs.place(run) };
  return { machine: computers.machineOf(name), record: async (command) => (computers.did(name, command), async () => undefined) };
};

export const newKey = (): string => randomBytes(24).toString("base64url");

/** Listens on 127.0.0.1 and answers the port. */
export function listen(parts: Parts, key: string, port: number): Promise<{ port: number; close(): void }> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: api(parts, key).fetch, hostname: "127.0.0.1", port }, (info) => resolve({ port: info.port, close: () => (server.close(), "closeAllConnections" in server && server.closeAllConnections()) })) as Server;
    serveExec(server, same(key), targetOf(parts));
    server.on("error", reject);
  });
}
