/**
 * The Runtime API: computers, tasks and runs, as the desktop app, the `nylorun` command and a
 * person's own agent use them. A task is an agent folder and a run is one try at it, on a fresh
 * computer. The operations under `/v1/images`, `/v1/plugins`, `/v1/models`, `/v1/host` and
 * `apply` belong to the computer the Runtime runs on; a Runtime in the cloud answers the others.
 */
import { z } from "zod";
import { AgentEnvironmentSchema } from "../folder/environment.js";

const text = z.string().min(1);
/** Also a folder's and a computer's name, so it can't leave its folder or read as a flag. */
export const NameSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/, "must be 1 to 64 lowercase letters, digits, dots, dashes and underscores, and start and end with a letter or digit");

/** What a run works on. The agent gets a copy of a folder or a file. */
export const ResourceSchema = z.union([
  z.strictObject({ folder: text }),
  z.strictObject({ file: text }),
  z.strictObject({ git: z.url({ protocol: /^https$/ }), ref: z.string().regex(/^(?!-)[A-Za-z0-9._/+-]{1,200}$/).optional() }),
]);
export type Resource = z.infer<typeof ResourceSchema>;

/** What is missing before a task can run. */
export type Need =
  | { readonly image: string; readonly bytes: number }
  | { readonly secret: string; readonly hosts: readonly string[]; readonly plugin?: string }
  | { readonly model: string | null };

export const NewComputerSchema = z.strictObject({
  name: NameSchema.optional(),
  /** Who asks, as the app shows it. */
  by: text.optional(),
  /** The format of `environment.json`. `image` also takes a name from `/v1/images`. */
  environment: AgentEnvironmentSchema.optional(),
  /** Seconds without a command before it stops. */
  idleStop: z.number().int().positive().optional(),
});
export type NewComputer = z.input<typeof NewComputerSchema>;

export interface Computer {
  readonly name: string;
  readonly status: "queued" | "starting" | "running" | "stopped";
  readonly by: string;
  /** The run it was made for. */
  readonly run?: number;
  /** What its task is for, or the last command run on it. */
  readonly doing?: string;
  readonly environment: z.infer<typeof AgentEnvironmentSchema>;
  readonly idleStop: number;
  readonly createdAt: string;
  /** When it last started. */
  readonly startedAt?: string;
  /** Why it did not start. */
  readonly problem?: string;
}

/** The first message of an `exec` socket. Then the caller sends input as binary messages. */
export const ExecStartSchema = z.strictObject({
  command: z.array(z.string()).min(1),
  cwd: text.optional(),
  /** A screen of this size, for a terminal. */
  screen: z.strictObject({ rows: z.number().int().positive(), cols: z.number().int().positive() }).optional(),
});
export type ExecStart = z.infer<typeof ExecStartSchema>;
/** A later text message: the input ended, the screen changed, or stop the command. */
export const ExecControlSchema = z.union([z.strictObject({ end: z.literal(true) }), z.strictObject({ screen: ExecStartSchema.shape.screen.unwrap() }), z.strictObject({ kill: z.literal(true) })]);
/** What the Runtime says. Output comes as binary messages, whose first byte is 1 or 2 for the stream. */
export type ExecNote = { readonly started: true; /** It had stopped: programs left running are gone. */ readonly restarted: boolean } | { readonly exit: number } | { readonly error: string };

const files = z.record(z.string(), z.string().nullable());
export const SaveTaskSchema = z.strictObject({
  /** The text of each file to write, by path. `null` deletes one; files left out stay. */
  files: files.optional(),
  /** Plugins of `/v1/plugins` to copy in. Copying one again updates it. */
  addPlugins: z.array(NameSchema).optional(),
  removePlugins: z.array(NameSchema).optional(),
  /** Links a folder of this computer instead of making one. */
  folder: text.optional(),
  /** Starts from a copy of this task. */
  from: NameSchema.optional(),
});
export type SaveTask = z.infer<typeof SaveTaskSchema>;
export const SavePluginSchema = z.strictObject({ files: files.optional(), /** A `.zip` of the folder, in base64. */ zip: z.base64().optional(), replace: z.boolean().optional() });
export type SavePlugin = z.infer<typeof SavePluginSchema>;

/** A file of a folder. `text` is left out when it isn't text, or is too long to show. */
export interface FolderFile {
  readonly path: string;
  readonly size: number;
  readonly text?: string;
}

export interface Task {
  readonly name: string;
  readonly description?: string;
  readonly folder: string;
  /** It lives outside `~/.nylorun`, and deleting the task leaves it there. */
  readonly linked: boolean;
  readonly model?: string;
  readonly environment?: z.infer<typeof AgentEnvironmentSchema>;
  readonly plugins: readonly string[];
  readonly updatedAt: string;
  /** What is wrong with a folder that can't run. */
  readonly problem?: string;
}
export interface TaskDetail extends Task {
  readonly files: readonly FolderFile[];
  /** Its plugins that have changed in `/v1/plugins` since they were copied. */
  readonly newer: readonly string[];
  readonly needs: readonly Need[];
}

export interface Plugin {
  readonly name: string;
  readonly description?: string;
  readonly version?: string;
  readonly folder: string;
  readonly updatedAt: string;
  readonly secrets: readonly { readonly name: string; readonly hosts: readonly string[]; readonly description?: string; readonly ready: boolean }[];
}
export interface PluginDetail extends Plugin {
  readonly files: readonly FolderFile[];
}

export const StartRunSchema = z.strictObject({
  task: NameSchema,
  resources: z.array(ResourceSchema).max(10).optional(),
  /** Who does the work, such as Codex. Left out, Nylorun's own agent does. */
  by: text.optional(),
  message: text.optional(),
  /** `<provider>/<model>` for Nylorun's own agent. */
  model: text.optional(),
});
export type StartRun = z.infer<typeof StartRunSchema>;
export const FinishRunSchema = z.strictObject({ result: text, failed: z.boolean().optional(), /** Files of the computer to keep. */ files: z.array(text).optional() });
export type FinishRun = z.infer<typeof FinishRunSchema>;
export const AnswerSchema = z.strictObject({ id: text, approved: z.boolean(), always: z.boolean().optional() });

export interface RunFile {
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}
export interface Run {
  readonly id: number;
  readonly task: string;
  readonly description?: string;
  /** `Nylorun`, or the name the caller gave. */
  readonly by: string;
  readonly status: "queued" | "running" | "waiting" | "completed" | "failed";
  /** The first line of what came out. */
  readonly result?: string;
  /** What it is doing now. */
  readonly doing?: string;
  readonly resources: readonly Resource[];
  readonly computer: string;
  /** Its computer and its copy were deleted. The result, files and changes stay. */
  readonly cleared?: boolean;
  readonly environment: z.infer<typeof AgentEnvironmentSchema>;
  readonly plugins: readonly string[];
  readonly model?: string;
  readonly asks: readonly { readonly effectId: string; readonly toolName: string; readonly server?: string; readonly input: unknown; readonly reason?: string }[];
  readonly files: readonly RunFile[];
  /** How many files it changed, once known. */
  readonly changed?: number;
  /** When its changes went into the person's files. */
  readonly appliedAt?: string;
  readonly createdAt: string;
  readonly endedAt?: string;
}
/** The file of a run that holds what it changed, as a Git patch. */
export const CHANGES_FILE = "changes.patch";

export interface Image {
  readonly name: string;
  readonly reference: string;
  readonly includes: string;
  readonly bytes: number;
  readonly status: "missing" | "downloading" | "ready" | "update" | "failed";
  /** From 0 to 1, while it downloads. */
  readonly done?: number;
  readonly problem?: string;
}

export const HostSettingsSchema = z.strictObject({
  computersAtOnce: z.number().int().min(1).max(32).optional(),
  keepDays: z.number().int().min(1).max(365).optional(),
  defaultModel: text.optional(),
});
export type HostSettings = z.infer<typeof HostSettingsSchema>;
export interface Host {
  readonly version: string;
  readonly home: string;
  readonly memoryBytes: number;
  readonly settings: { readonly computersAtOnce: number; readonly keepDays: number; readonly defaultModel?: string };
  readonly space: { readonly used: number; readonly left: number; /** New computers wait until this much is free. */ readonly needed: number; readonly computers: Readonly<Record<string, number>>; readonly images: Readonly<Record<string, number>> };
  /** Why this computer can't start virtual machines. */
  readonly problem?: string;
}

export interface ModelProvider {
  readonly provider: string;
  readonly name: string;
  /** The secret that holds its key. */
  readonly secret: string;
  readonly key: "missing" | "ready" | "refused";
  readonly models: readonly { readonly id: string; readonly name: string }[];
}

export interface RunEvent {
  readonly type: string;
  readonly at: string;
  readonly [field: string]: any;
}

/** An answer that isn't a success. `needs` says what is missing, when that is why. */
export class RuntimeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly needs?: readonly Need[],
  ) {
    super(message);
    this.name = "RuntimeApiError";
  }
}

/** The data of each server-sent event of `body`, with its number. */
async function* eventsOf(body: ReadableStream<Uint8Array>): AsyncGenerator<{ seq: number; event: RunEvent }> {
  const reader = body.pipeThrough(new TextDecoderStream() as never).getReader() as ReadableStreamDefaultReader<string>;
  let held = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const blocks = (held + value).split("\n\n");
      held = blocks.pop()!;
      for (const block of blocks) {
        const field = (name: string) => block.split("\n").filter((line) => line.startsWith(`${name}:`)).map((line) => line.slice(name.length + 1).trimStart()).join("\n");
        if (field("data")) yield { seq: Number(field("id")), event: JSON.parse(field("data")) as RunEvent };
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export interface RuntimeAddress {
  readonly url: string;
  readonly key: string;
}

/** The client the app and the command use. `address` is asked before each call, so a Runtime may move. */
export function runtimeClient(address: () => RuntimeAddress | Promise<RuntimeAddress>, call: typeof fetch = (...args) => fetch(...args)) {
  const request = async (method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> => {
    const { url, key } = await address();
    const answer = await call(`${url}/v1${path}`, {
      method,
      ...(signal ? { signal } : {}),
      headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (answer.ok) return answer;
    const said = (await answer.json().catch(() => ({}))) as { error?: string; needs?: Need[] };
    throw new RuntimeApiError(said.error ?? `The Runtime answered ${answer.status}`, answer.status, said.needs);
  };
  const json = async <T>(method: string, path: string, body?: unknown) => (await (await request(method, path, body)).json()) as T;
  const nothing = async (method: string, path: string, body?: unknown) => void (await request(method, path, body));
  const at = (kind: string, name: string | number, rest = "") => `/${kind}/${encodeURIComponent(name)}${rest}`;
  return {
    computers: () => json<Computer[]>("GET", "/computers"),
    createComputer: (input: NewComputer) => json<Computer>("POST", "/computers", input),
    stopComputer: (name: string) => json<Computer>("POST", at("computers", name, "/stop")),
    deleteComputer: (name: string) => nothing("DELETE", at("computers", name)),
    /** A socket that runs one command. `name` is a computer's, or a run's number. */
    async exec(name: string | number, start: ExecStart): Promise<WebSocket> {
      const { url, key } = await address();
      // A page can't set a header on a socket, so the key goes with the protocol.
      const socket = new WebSocket(`${url.replace(/^http/, "ws")}/v1${at("computers", name, "/exec")}`, ["nylorun", `key.${key}`]);
      socket.binaryType = "arraybuffer";
      socket.addEventListener("open", () => socket.send(JSON.stringify(start)), { once: true });
      return socket;
    },
    tasks: () => json<Task[]>("GET", "/tasks"),
    task: (name: string) => json<TaskDetail>("GET", at("tasks", name)),
    saveTask: (name: string, input: SaveTask) => json<TaskDetail>("PUT", at("tasks", name), input),
    deleteTask: (name: string) => nothing("DELETE", at("tasks", name)),
    runs: () => json<Run[]>("GET", "/runs"),
    startRun: (input: StartRun) => json<Run>("POST", "/runs", input),
    run: (id: number) => json<Run>("GET", at("runs", id)),
    deleteRun: (id: number) => nothing("DELETE", at("runs", id)),
    async *events(id: number, after = -1, signal?: AbortSignal) {
      const { body } = await request("GET", at("runs", id, `/events?after=${after}`), undefined, signal);
      if (body) yield* eventsOf(body);
    },
    sendMessage: (id: number, message: string) => json<Run>("POST", at("runs", id, "/messages"), { message }),
    answer: (id: number, answer: z.infer<typeof AnswerSchema>) => json<Run>("POST", at("runs", id, "/answers"), answer),
    stopRun: (id: number) => json<Run>("POST", at("runs", id, "/stop")),
    finishRun: (id: number, input: FinishRun) => json<Run>("POST", at("runs", id, "/finish"), input),
    runFile: (id: number, file: string) => request("GET", at("runs", id, `/files/${encodeURIComponent(file)}`)),
    applyRun: (id: number) => json<{ applied: string[] }>("POST", at("runs", id, "/apply")),
    images: () => json<Image[]>("GET", "/images"),
    downloadImage: (name: string) => json<Image>("PUT", at("images", name)),
    deleteImage: (name: string) => nothing("DELETE", at("images", name)),
    plugins: () => json<Plugin[]>("GET", "/plugins"),
    plugin: (name: string) => json<PluginDetail>("GET", at("plugins", name)),
    savePlugin: (name: string, input: SavePlugin) => json<PluginDetail>("PUT", at("plugins", name), input),
    deletePlugin: (name: string) => nothing("DELETE", at("plugins", name)),
    host: () => json<Host>("GET", "/host"),
    changeHost: (settings: HostSettings) => json<Host>("PATCH", "/host", settings),
    models: () => json<ModelProvider[]>("GET", "/models"),
  };
}
export type RuntimeClient = ReturnType<typeof runtimeClient>;
