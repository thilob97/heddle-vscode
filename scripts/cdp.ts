// Kleine CDP-Hilfen für Screenshot- und Video-Aufnahme: Verbindung über
// WebSocket, Zielsuche am Debug-Port und Ereignisverteilung. Beide Skripte
// sprechen ausschließlich mit einem lokal gestarteten VS Code.

import * as net from "node:net";

export interface Connection {
  send(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
  close(): void;
}

export interface Target {
  id: string;
  type: string;
  url: string;
  title: string;
  webSocketDebuggerUrl?: string;
}

export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function targetOf(value: unknown): Target | undefined {
  const record = recordOf(value);
  if (!record) return undefined;
  const { id, type, url, title, webSocketDebuggerUrl } = record;
  if (typeof id !== "string" || typeof type !== "string" || typeof url !== "string") return undefined;
  if (typeof title !== "string") return undefined;
  return {
    id,
    type,
    url,
    title,
    webSocketDebuggerUrl:
      typeof webSocketDebuggerUrl === "string" ? webSocketDebuggerUrl : undefined,
  };
}

export function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

export async function freePort(): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<number>();
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    server.close(() => (port ? resolve(port) : reject(new Error("kein freier Port"))));
  });
  return promise;
}

export async function connect(webSocketDebuggerUrl: string, timeoutMs = 8_000): Promise<Connection> {
  const ws = new WebSocket(webSocketDebuggerUrl);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const openTimer = setTimeout(() => {
    try {
      ws.close();
    } catch {
      // Verbindung war noch nicht offen.
    }
    reject(new Error("CDP-Verbindung: Zeitüberschreitung"));
  }, timeoutMs);
  ws.onopen = () => {
    clearTimeout(openTimer);
    resolve();
  };
  ws.onerror = (event) => {
    clearTimeout(openTimer);
    reject(new Error(`CDP-Verbindung fehlgeschlagen: ${String(event)}`));
  };
  await promise;

  let nextId = 0;
  const pending = new Map<number, (message: unknown) => void>();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    if (!message.id) return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    waiter(message);
  });
  ws.addEventListener("close", () => {
    for (const [id, waiter] of pending) {
      pending.delete(id);
      waiter({ error: { message: "CDP-Verbindung geschlossen" } });
    }
  });

  const send = (method: string, params: unknown = {}, timeoutMs = 15_000): Promise<unknown> => {
    const id = ++nextId;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    pending.set(id, (message) => {
      const typed = message as { result?: unknown; error?: { message?: string } };
      if (typed.error) reject(new Error(typed.error.message ?? "CDP-Fehler"));
      else resolve(typed.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP ${method}: Zeitüberschreitung`));
    }, timeoutMs);
    return promise.finally(() => clearTimeout(timer));
  };

  return {
    send(method: string, params: unknown = {}, timeoutMs?: number): Promise<unknown> {
      return send(method, params, timeoutMs);
    },
    close(): void {
      ws.close();
    },
  };
}

export async function listTargets(port: number): Promise<Target[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) throw new Error(`CDP-Liste: HTTP ${response.status}`);
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error("CDP-Liste ist kein Array");
  return payload.map(targetOf).filter((target): target is Target => target !== undefined);
}

export async function waitForPageTarget(port: number, timeoutMs = 60_000): Promise<Target> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const target = (await listTargets(port)).find(
        (entry) => entry.type === "page" && entry.url.includes("workbench"),
      );
      if (target?.webSocketDebuggerUrl) return target;
    } catch {
      // Der Debug-Port ist noch nicht bereit.
    }
    await delay(250);
  }
  throw new Error("VS-Code-Seite am CDP-Port nicht gefunden");
}
