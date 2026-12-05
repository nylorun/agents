/**
 * A harness's connection to core: a WebSocket to the Harness API listener, with the
 * harness credential (`Authorization: Bearer`, `NYLORUN_HARNESS_TOKEN`) and the API version
 * header. Each connection runs one `createHarness`: it says `hello`, leases runs, and answers
 * core's `workspace.*` requests (`serve`). When the connection is lost its runs stop (core gives
 * their segments to the next advance, which resumes them by replay) and the client connects
 * again after a jittered backoff (`harness.reconnect` in the Host tuning, 0.5 to 10 s).
 *
 * A pod's engine (`redialOnClockJump`) also watches for a freeze and resume (an Agent Substrate
 * restore): it drops the connection attempt in flight, token request included, and dials again
 * at once, instead of waiting for TCP to resend what the freeze lost.
 */
import { TENANT_HEADER } from "@nylorun/core/compatibility";
import { createChannel, type HarnessChannel, type RequestHandler } from "@nylorun/core/harness-api";
import { createHarness, type Harness, type HarnessOptions } from "@nylorun/harness/api";
import { WebSocket } from "ws";
import { HARNESS_API_HEADER, HARNESS_API_TRANSPORT, HARNESS_MAX_PAYLOAD } from "@nylorun/core/harness-api";
import { wsPort, type WsPortOptions } from "./ws-port.js";
import { hostTuning } from "../tuning.js";
import { watchClockJumps } from "./clock-jump.js";

export interface HarnessClientOptions
  extends Omit<HarnessOptions, "channel" | "logger"> {
  /** The Harness API, e.g. `ws://runtime:4200/nylorun/harness/v1` (`NYLORUN_HARNESS_URL`). */
  readonly url: string;
  /**
   * `NYLORUN_HARNESS_TOKEN`, or, for a pod sandbox's engine, a function that answers
   * a current host token before each connection (it renews, or joins again). The signal aborts
   * it when the attempt is dropped.
   */
  readonly token: string | ((signal?: AbortSignal) => Promise<string>);
  readonly logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
  /** Answers core's requests (`workspace.*`). */
  readonly serve?: RequestHandler;
  /** The Tenant this connection is for (`Nylorun-Tenant`); absent, the Host's own. */
  readonly tenant?: string;
  /** Reconnect backoff bounds. Default `harness.reconnect` (Host tuning, 500 ms to 10 s). */
  readonly backoff?: { readonly minMs: number; readonly maxMs: number };
  readonly liveness?: Omit<WsPortOptions, "ping">;
  /**
   * Drop an attempt in flight and dial again at once when the process was frozen and resumed
   * (`clock-jump.ts`): a pod's engine, which Agent Substrate suspends to a memory snapshot.
   */
  readonly redialOnClockJump?: boolean;
  /** The clock and timings `redialOnClockJump` watches with (tests set them). */
  readonly clockJumps?: Parameters<typeof watchClockJumps>[1];
}

export interface HarnessClient {
  /** Resolves once the first connection's `hello` is answered. */
  readonly ready: Promise<void>;
  /** Connected, and `hello` answered. */
  readonly connected: boolean;
  /** The current connection's channel, while there is one. */
  channel(): HarnessChannel | undefined;
  /** Stops leasing, gives its runs back (at most `waitMs`), and closes the connection. */
  stop(waitMs?: number): Promise<void>;
}

export function connectHarness(options: HarnessClientOptions): HarnessClient {
  const { logger } = options;
  const tuning = hostTuning().harness;
  const backoff = options.backoff ?? tuning.reconnect;
  let stopped = false;
  let connected = false;
  let current: { channel: HarnessChannel; harness: Harness } | undefined;
  let wake: (() => void) | undefined;
  /** The connection attempt in flight (token, then handshake), until it opens or fails. */
  let attempting: AbortController | undefined;
  let attempt = 0;
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));

  const open = async () => {
    const controller = new AbortController();
    attempting = controller;
    try {
      const token = typeof options.token === "string" ? options.token : await options.token(controller.signal);
      controller.signal.throwIfAborted();
      return await dial(token, controller.signal);
    } finally {
      if (attempting === controller) attempting = undefined;
    }
  };

  const dial = (token: string, signal: AbortSignal) =>
    new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(options.url, {
        headers: {
          authorization: `Bearer ${token}`,
          [HARNESS_API_HEADER]: HARNESS_API_TRANSPORT,
          ...(options.tenant === undefined ? {} : { [TENANT_HEADER]: options.tenant }),
        },
        maxPayload: HARNESS_MAX_PAYLOAD,
        handshakeTimeout: tuning.handshakeTimeoutMs,
      });
      socket.once("open", () => {
        socket.removeAllListeners("error");
        resolve(socket);
      });
      socket.once("unexpected-response", (_request, response) => {
        socket.removeAllListeners("error");
        socket.on("error", () => undefined);
        reject(new Error(`The Harness API refused the connection: ${response.statusCode ?? 0}`));
        response.resume();
        socket.terminate();
      });
      socket.once("error", reject);
      signal.addEventListener(
        "abort",
        () => {
          socket.removeAllListeners("error");
          socket.on("error", () => undefined);
          socket.terminate();
          reject(signal.reason instanceof Error ? signal.reason : new Error("connection attempt dropped"));
        },
        { once: true },
      );
    });

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      timer.unref();
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });

  const session = async () => {
    const socket = await open();
    if (stopped) return void socket.close(1000, "harness stopped");
    const channel = createChannel(wsPort(socket, options.liveness ?? {}), { validate: true });
    if (options.serve) channel.handle(options.serve);
    const harness = createHarness({ ...options, channel, logger });
    current = { channel, harness };
    const lost = new Promise<string>((resolve) => channel.onClose(resolve));
    try {
      await harness.start();
      connected = true;
      markReady();
      logger.info("harness_connected", { url: options.url });
      const reason = await lost;
      logger.warn("harness_connection_lost", { reason });
    } finally {
      connected = false;
      // The connection is gone: its runs were aborted with it; let them wind down.
      if (!stopped) await harness.stop(tuning.reconnectStopMs);
      channel.close("reconnecting");
      current = undefined;
    }
  };

  const watch = options.redialOnClockJump
    ? watchClockJumps((jumpedMs) => {
        const inFlight = attempting !== undefined;
        logger.info("harness_clock_jumped", { jumpedMs, redial: inFlight || wake !== undefined });
        attempt = 0;
        attempting?.abort(new Error(`the process resumed after ${jumpedMs} ms`));
        wake?.();
      }, options.clockJumps)
    : undefined;

  const loop = (async () => {
    while (!stopped) {
      const started = Date.now();
      try {
        await session();
      } catch (error) {
        if (!stopped)
          logger.warn("harness_connect_failed", {
            url: options.url,
            message: error instanceof Error ? error.message : String(error),
          });
      }
      if (stopped) break;
      // A connection that lasted resets the backoff.
      if (Date.now() - started > backoff.maxMs) attempt = 0;
      const ceiling = Math.min(backoff.maxMs, backoff.minMs * 2 ** attempt);
      attempt += 1;
      await pause(backoff.minMs + Math.random() * Math.max(0, ceiling - backoff.minMs));
    }
  })();

  return {
    ready,
    get connected() {
      return connected;
    },
    channel: () => current?.channel,
    async stop(waitMs = tuning.stopMs) {
      stopped = true;
      watch?.stop();
      attempting?.abort(new Error("harness stopped"));
      wake?.();
      const live = current;
      if (live) {
        await live.harness.stop(waitMs);
        live.channel.close("harness stopped");
      }
      await loop;
    },
  };
}
