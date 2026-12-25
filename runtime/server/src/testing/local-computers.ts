/**
 * Pod Agents for tests, with no cluster: an in-memory sandboxes service (`fake-sandboxes.ts`) and a
 * sandbox gateway in this process that serves each pod as a computer (`harness/computer.ts`) from
 * a temporary directory on this machine. Commands run as plain child processes of this process,
 * through the `local` backend a pod's engine runs; `/workspace`, `/skills`, `/plugins` and
 * `/harness` in their paths and command lines are that directory's.
 *
 * For tests only: it isolates nothing. A Runtime runs every sandbox as a pod on Kubernetes
 * (`nylorun local sandbox enable`).
 */
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { localBackend } from "../adapters/sandbox/local.js";
import { computerHandler } from "../harness/computer.js";
import type { SandboxHandle } from "../shared/sandbox/types.js";
import type { TenantPods } from "../tenant/context.js";
import { fakeSandboxes, type FakeSandboxes } from "./fake-sandboxes.js";

export interface LocalComputersOptions {
  /** Where each pod's directory is made; the caller removes it after `close`. */
  readonly root: string;
  /** The environment commands start from. Default: `PATH` of the usual system directories. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Watches each command before it runs (its sandbox name and command line, as sent). */
  readonly onExec?: (name: string, command: string) => void;
}

export interface LocalComputers {
  /** What a Tenant opens with (`TenantOpenHooks.pods`, `startEphemeralRuntime({ pods })`). */
  readonly pods: TenantPods;
  /** The in-memory sandboxes service, to watch or drive what the cluster does. */
  readonly sandboxes: FakeSandboxes;
  /** Pod `name`'s directory on this machine, holding `workspace/`, `skills/`, `plugins/` and `harness/`. */
  directoryOf(name: string): string;
  /**
   * Stops the gateway and makes the pods' files writable again (a skill's are mounted read-only),
   * so the caller can remove `root`.
   */
  close(): Promise<void>;
}

/** The pod paths a test pod keeps in its own directory. */
const POD_ROOTS = ["workspace", "skills", "plugins", "harness"] as const;
const POD_PATH = new RegExp(`(^|[\\s'"=:(<>|;&])/(${POD_ROOTS.join("|")})(?=/|$|[\\s'"):;&|<>])`, "g");

/** `value` with the pod paths in it moved under `directory`. */
function mapped(value: string, directory: string): string {
  return value.replace(POD_PATH, (_, before: string, root: string) => `${before}${join(directory, root)}`);
}

/** A handle on `local` whose pod paths are `directory`'s, as a pod's are its own. */
function podHandle(local: SandboxHandle, directory: string): SandboxHandle {
  return new Proxy(local, {
    get(target, prop) {
      if (prop === "exec")
        return (request: Parameters<SandboxHandle["exec"]>[0], signal: AbortSignal) =>
          target.exec(
            {
              ...request,
              command: mapped(request.command, directory),
              cwd: mapped(request.cwd, directory),
              ...(request.env
                ? { env: Object.fromEntries(Object.entries(request.env).map(([name, value]) => [name, mapped(value, directory)])) }
                : {}),
            },
            signal,
          );
      if (prop === "readFile" || prop === "readBytes" || prop === "writeFile" || prop === "listFiles")
        return (path: string, ...rest: unknown[]) =>
          (target[prop] as (path: string, ...rest: unknown[]) => unknown).call(target, mapped(path, directory), ...rest);
      if (prop === "workspace") return "/workspace";
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Gives the owner write access to every directory under `path`, so it can be removed. */
function writable(path: string): void {
  if (!existsSync(path)) return;
  const info = lstatSync(path);
  if (!info.isDirectory()) return;
  chmodSync(path, info.mode | 0o700);
  for (const name of readdirSync(path)) writable(join(path, name));
}

/** Starts the gateway and the sandboxes service; `close` when the Tenant using them is closed. */
export async function localComputers(options: LocalComputersOptions): Promise<LocalComputers> {
  const root = options.root;
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const env = options.env ?? { PATH: "/usr/local/bin:/usr/bin:/bin" };
  const directoryOf = (name: string) => join(root, name);
  const handlers = new Map<string, Promise<ReturnType<typeof computerHandler>>>();
  const handlerOf = (name: string) => {
    let handler = handlers.get(name);
    if (!handler) {
      handler = (async () => {
        const directory = directoryOf(name);
        for (const dir of POD_ROOTS) mkdirSync(join(directory, dir), { recursive: true });
        const local = await localBackend({
          env,
          workspace: join(directory, "workspace"),
          harnessRoot: join(directory, "harness"),
          shell: "/bin/sh",
        }).open({ key: name, cpus: 1, memoryMiB: 512, network: { preset: "none", hosts: [], suffixes: [] } });
        const handle = podHandle(local, directory);
        const watched: SandboxHandle = options.onExec
          ? new Proxy(handle, {
              get(target, prop) {
                if (prop === "exec")
                  return (request: Parameters<SandboxHandle["exec"]>[0], signal: AbortSignal) => {
                    options.onExec!(name, request.command);
                    return target.exec(request, signal);
                  };
                return Reflect.get(target, prop);
              },
            })
          : handle;
        return computerHandler({ handle: watched, key: publicKey, name, ready: () => true });
      })();
      handlers.set(name, handler);
    }
    return handler;
  };
  // The sandbox gateway: `/<sandbox>/<route>` to that computer's routes.
  const gateway: Server = createServer((request, response) => {
    const match = /^\/([^/?]+)(.*)$/.exec(request.url ?? "/");
    if (!match) return void response.writeHead(404).end();
    request.url = match[2]!.startsWith("/") ? match[2]! : `/${match[2]!}`;
    void handlerOf(match[1]!).then(
      (handler) => handler(request, response),
      (error: unknown) => response.writeHead(500).end(error instanceof Error ? error.message : String(error)),
    );
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const sandboxes = fakeSandboxes();
  return {
    pods: {
      client: sandboxes,
      harnessImage: "nylorun-runtime:test",
      computer: {
        gatewayUrl: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`,
        ticketKey: privateKey,
        ttlMs: 600_000,
      },
    },
    sandboxes,
    directoryOf,
    async close() {
      gateway.closeAllConnections();
      await new Promise((resolve) => gateway.close(resolve));
      writable(root);
    },
  };
}
