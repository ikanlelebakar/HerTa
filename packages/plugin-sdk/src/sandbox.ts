import type {
  PluginBundle,
  PluginHttpFetchRequest,
  PluginHttpFetchResponse,
  PluginReadScope,
} from "./types";
import { isUrlAllowedByManifest } from "./validation";

export const DEFAULT_WORKER_TIMEOUT_MS = 5_000;
export const MAX_WORKER_TIMEOUT_MS = 15_000;

export interface PluginWorkerHandle {
  postMessage(message: unknown): void;
  terminate(): void | Promise<void>;
}

export interface PluginWorkerTransport {
  spawn(
    bootstrapScript: string,
    onMessage: (message: unknown) => void,
    onError: (error: Error) => void,
  ): PluginWorkerHandle | Promise<PluginWorkerHandle>;
}

export type HostHttpFetchFn = (
  request: PluginHttpFetchRequest,
  allowedDomains: readonly string[],
) => Promise<PluginHttpFetchResponse>;

export type HostSecretReader = (key: string) => Promise<string | null>;

export interface PluginSandboxHostOptions {
  bundle: PluginBundle;
  transport: PluginWorkerTransport;
  hostHttpFetch: HostHttpFetchFn;
  getSecret: HostSecretReader;
  defaultTimeoutMs?: number;
}

export type PluginInvokeMethod = "importer" | "market_feed" | "widget" | "connector";

const READ_SCOPE_TO_SLICE_KEY: Record<PluginReadScope, string> = {
  "wallets:read": "wallets",
  "transactions:read": "transactions",
  "budgets:read": "budgets",
  "portfolio:read": "portfolio",
  "debts:read": "debts",
  "health:read": "health",
  "net_worth:read": "netWorth",
};

/** Strictly filters read-only financial data to ONLY fields authorized by manifest.permissions.readScopes. */
export function filterSnapshotByReadScopes(
  snapshot: Record<string, unknown>,
  readScopes: readonly PluginReadScope[],
): Record<string, unknown> {
  const allowedKeys = new Set(readScopes.map((scope) => READ_SCOPE_TO_SLICE_KEY[scope]));
  const filtered: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (key in snapshot) {
      filtered[key] = snapshot[key];
    }
  }
  return filtered;
}

/**
 * Generates the isolated Worker bootstrap script.
 * Shadows direct network/storage globals BEFORE evaluating user workerCode so all
 * outbound HTTP requests and secrets must flow through the Host Bridge RPC.
 */
export function buildWorkerBootstrapScript(workerCode: string, pluginId: string): string {
  const safePluginId = JSON.stringify(pluginId);
  return `"use strict";
(function () {
  var __post = typeof postMessage === "function" ? postMessage.bind(globalThis) : null;
  var __onMsg = null;
  if (typeof globalThis.addEventListener === "function") {
    __onMsg = function (cb) {
      globalThis.addEventListener("message", function (ev) { cb(ev.data); });
    };
  }

  var BLOCKED_MSG = "Direct network access is blocked in HerTa plugin sandbox; use ctx.httpFetch()";
  var blockedFn = function () { throw new Error(BLOCKED_MSG); };
  var BlockedCtor = function () { throw new Error(BLOCKED_MSG); };
  var blockedGlobals = [
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "importScripts",
    "indexedDB",
    "caches"
  ];
  for (var i = 0; i < blockedGlobals.length; i++) {
    var name = blockedGlobals[i];
    try {
      Object.defineProperty(globalThis, name, {
        value: name === "fetch" || name === "importScripts" ? blockedFn : BlockedCtor,
        writable: false,
        configurable: false,
      });
    } catch (_e) {
      try { globalThis[name] = name === "fetch" || name === "importScripts" ? blockedFn : BlockedCtor; } catch (_e2) {}
    }
  }

  var pendingRpc = Object.create(null);
  var rpcCounter = 0;
  function sendRpc(kind, payload) {
    return new Promise(function (resolve, reject) {
      var id = "rpc-" + (++rpcCounter);
      pendingRpc[id] = { resolve: resolve, reject: reject };
      __post({ type: "rpc_req", id: id, kind: kind, payload: payload });
    });
  }

  var ctx = Object.freeze({
    pluginId: ${safePluginId},
    httpFetch: function (req) { return sendRpc("http_fetch", req); },
    getSecret: function (key) { return sendRpc("get_secret", { key: key }); },
  });

  var handlers = Object.create(null);
  function register(map) {
    if (map && typeof map === "object") {
      var keys = Object.keys(map);
      for (var k = 0; k < keys.length; k++) {
        if (typeof map[keys[k]] === "function") {
          handlers[keys[k]] = map[keys[k]];
        }
      }
    }
  }

  var initError = null;
  try {
    var returned = (function (
      ctx,
      register,
      fetch,
      XMLHttpRequest,
      WebSocket,
      EventSource,
      importScripts,
      indexedDB,
      caches
    ) {
      "use strict";
${workerCode}
    })(
      ctx,
      register,
      blockedFn,
      BlockedCtor,
      BlockedCtor,
      BlockedCtor,
      blockedFn,
      BlockedCtor,
      BlockedCtor
    );
    if (returned && typeof returned === "object") {
      register(returned);
    }
  } catch (err) {
    initError = err && err.message ? String(err.message) : String(err);
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "rpc_res") {
      var waiter = pendingRpc[msg.id];
      if (!waiter) return;
      delete pendingRpc[msg.id];
      if (msg.ok) waiter.resolve(msg.result);
      else waiter.reject(new Error(msg.error || "Host RPC error"));
      return;
    }
    if (msg.type === "invoke") {
      if (initError) {
        __post({ type: "invoke_res", id: msg.id, ok: false, error: initError });
        return;
      }
      var fn = handlers[msg.method];
      if (typeof fn !== "function") {
        __post({ type: "invoke_res", id: msg.id, ok: false, error: "Handler not registered for method: " + msg.method });
        return;
      }
      Promise.resolve()
        .then(function () { return fn(msg.payload, ctx); })
        .then(
          function (result) { __post({ type: "invoke_res", id: msg.id, ok: true, result: result }); },
          function (err) {
            __post({
              type: "invoke_res",
              id: msg.id,
              ok: false,
              error: err && err.message ? String(err.message) : String(err),
            });
          }
        );
    }
  }

  if (__onMsg) {
    __onMsg(handleMessage);
  } else {
    globalThis.onmessage = function (ev) { handleMessage(ev && ev.data !== undefined ? ev.data : ev); };
  }
  __post({ type: "ready" });
})();
`;
}

/** Browser / Tauri WebView transport using Blob URL Web Workers. */
export function createBlobWorkerTransport(): PluginWorkerTransport {
  return {
    spawn(bootstrapScript, onMessage, onError) {
      if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined") {
        throw new Error("Web Worker API is unavailable in this runtime");
      }
      const blob = new Blob([bootstrapScript], { type: "text/javascript" });
      const blobUrl = URL.createObjectURL(blob);
      const worker = new Worker(blobUrl);
      worker.onmessage = (event) => onMessage(event.data);
      worker.onerror = (event) => onError(new Error(event.message || "Plugin worker error"));
      return {
        postMessage(message) {
          worker.postMessage(message);
        },
        terminate() {
          worker.terminate();
          URL.revokeObjectURL(blobUrl);
        },
      };
    },
  };
}

interface NodeWorkerLike {
  on(event: "message", cb: (data: unknown) => void): void;
  on(event: "error", cb: (err: unknown) => void): void;
  postMessage(message: unknown): void;
  terminate(): Promise<number>;
}

/**
 * Node.js worker_threads transport for Vitest (`environment: "node"`) security tests.
 * Runs the exact same bootstrap script in a real OS thread so infinite loops terminate cleanly.
 */
export function createNodeWorkerTransport(): PluginWorkerTransport {
  return {
    async spawn(bootstrapScript, onMessage, onError) {
      const moduleId = ["node", "worker_threads"].join(":");
      const mod = (await import(/* @vite-ignore */ moduleId)) as {
        Worker: new (code: string, options: { eval: boolean }) => NodeWorkerLike;
      };
      const shim = `
const { parentPort } = require("node:worker_threads");
globalThis.postMessage = (msg) => parentPort.postMessage(msg);
const listeners = [];
globalThis.addEventListener = (type, cb) => { if (type === "message") listeners.push(cb); };
parentPort.on("message", (data) => {
  for (const cb of listeners) cb({ data });
  if (typeof globalThis.onmessage === "function") globalThis.onmessage({ data });
});
${bootstrapScript}
`;
      const worker = new mod.Worker(shim, { eval: true });
      worker.on("message", (data: unknown) => onMessage(data));
      worker.on("error", (err: unknown) => onError(err instanceof Error ? err : new Error(String(err))));
      return {
        postMessage(message) {
          worker.postMessage(message);
        },
        async terminate() {
          await worker.terminate();
        },
      };
    },
  };
}

interface WorkerMessage {
  type: "ready" | "rpc_req" | "invoke_res";
  id?: string;
  kind?: "http_fetch" | "get_secret";
  payload?: unknown;
  ok?: boolean;
  result?: unknown;
  error?: string;
}

export class PluginSandboxHost {
  private readonly bundle: PluginBundle;
  private readonly transport: PluginWorkerTransport;
  private readonly hostHttpFetch: HostHttpFetchFn;
  private readonly getSecret: HostSecretReader;
  private readonly defaultTimeoutMs: number;
  private readonly activeHandles = new Set<PluginWorkerHandle>();
  private disposed = false;

  constructor(options: PluginSandboxHostOptions) {
    this.bundle = options.bundle;
    this.transport = options.transport;
    this.hostHttpFetch = options.hostHttpFetch;
    this.getSecret = options.getSecret;
    this.defaultTimeoutMs = Math.min(
      MAX_WORKER_TIMEOUT_MS,
      Math.max(100, options.defaultTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS),
    );
  }

  async invoke<TResult = unknown>(
    method: PluginInvokeMethod,
    payload: unknown,
    options?: { timeoutMs?: number },
  ): Promise<TResult> {
    if (this.disposed) {
      throw new Error(`Plugin sandbox "${this.bundle.manifest.id}" has been terminated`);
    }
    const workerCode = this.bundle.workerCode;
    if (!workerCode || !workerCode.trim()) {
      throw new Error(`Plugin "${this.bundle.manifest.id}" has no executable workerCode`);
    }

    const timeoutMs = Math.min(
      MAX_WORKER_TIMEOUT_MS,
      Math.max(50, options?.timeoutMs ?? this.defaultTimeoutMs),
    );
    const script = buildWorkerBootstrapScript(workerCode, this.bundle.manifest.id);
    const invokeId = `inv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    let handle: PluginWorkerHandle | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (handle) {
        this.activeHandles.delete(handle);
        const h = handle;
        handle = null;
        void Promise.resolve(h.terminate()).catch(() => {});
      }
    };

    return new Promise<TResult>((resolve, reject) => {
      const finish = (err: Error | null, result?: TResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(result as TResult);
      };

      timer = setTimeout(() => {
        finish(new Error(`Plugin "${this.bundle.manifest.id}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const handleRpc = async (msg: WorkerMessage) => {
        const rpcId = msg.id;
        if (!rpcId || !handle) return;
        try {
          if (msg.kind === "http_fetch") {
            const req = msg.payload as PluginHttpFetchRequest | undefined;
            if (!req || typeof req.url !== "string") {
              throw new Error("httpFetch requires a valid request with url");
            }
            const allowedDomains = this.bundle.manifest.permissions.networkDomains;
            if (!isUrlAllowedByManifest(req.url, allowedDomains)) {
              throw new Error(`URL "${req.url}" is not allowed by plugin manifest networkDomains`);
            }
            const res = await this.hostHttpFetch(req, allowedDomains);
            handle?.postMessage({ type: "rpc_res", id: rpcId, ok: true, result: res });
            return;
          }
          if (msg.kind === "get_secret") {
            const key = (msg.payload as { key?: unknown } | undefined)?.key;
            if (typeof key !== "string" || !key) {
              throw new Error("getSecret requires a non-empty key");
            }
            const declared = (this.bundle.manifest.permissions.secrets ?? []).some((s) => s.key === key);
            if (!declared) {
              throw new Error(`Secret key "${key}" is not declared in plugin manifest permissions.secrets`);
            }
            const secretValue = await this.getSecret(key);
            handle?.postMessage({ type: "rpc_res", id: rpcId, ok: true, result: secretValue });
            return;
          }
          throw new Error(`Unknown host RPC kind: ${String(msg.kind)}`);
        } catch (error) {
          handle?.postMessage({
            type: "rpc_res",
            id: rpcId,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      };

      const onMessage = (raw: unknown) => {
        if (settled || !raw || typeof raw !== "object") return;
        const msg = raw as WorkerMessage;
        if (msg.type === "ready") {
          handle?.postMessage({ type: "invoke", id: invokeId, method, payload });
          return;
        }
        if (msg.type === "rpc_req") {
          void handleRpc(msg);
          return;
        }
        if (msg.type === "invoke_res" && msg.id === invokeId) {
          if (msg.ok) finish(null, msg.result as TResult);
          else finish(new Error(msg.error || "Plugin execution failed"));
        }
      };

      const onError = (error: Error) => {
        finish(error);
      };

      Promise.resolve(this.transport.spawn(script, onMessage, onError)).then(
        (spawned) => {
          if (settled || this.disposed) {
            void Promise.resolve(spawned.terminate()).catch(() => {});
            return;
          }
          handle = spawned;
          this.activeHandles.add(spawned);
        },
        (error) => finish(error instanceof Error ? error : new Error(String(error))),
      );
    });
  }

  terminateAll(): void {
    this.disposed = true;
    for (const handle of this.activeHandles) {
      void Promise.resolve(handle.terminate()).catch(() => {});
    }
    this.activeHandles.clear();
  }
}
