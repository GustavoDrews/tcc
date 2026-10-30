import { vi } from "vitest";
import rolePermissions from "./rolePermissions.json";
import type { Role } from "../auth/permissions";

export interface FakeRequest {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
  search: URLSearchParams;
}

export interface FakeReply {
  status?: number;
  json?: unknown;
}

export type FakeRoute = (request: FakeRequest) => FakeReply | Promise<FakeReply>;

/** Usuário de teste com as permissões que a API de verdade daria ao perfil (a cópia é conferida contra a API). */
export function sessionPayload(role: Role = "admin", overrides: { username?: string; mustChangePassword?: boolean; displayName?: string } = {}) {
  return {
    user: {
      id: `00000000-0000-0000-0000-${role === "admin" ? "000000000001" : role === "manager" ? "000000000002" : "000000000003"}`,
      username: overrides.username ?? `${role}.teste`,
      displayName: overrides.displayName ?? `Usuário ${role}`,
      role,
      mustChangePassword: overrides.mustChangePassword ?? false
    },
    permissions: rolePermissions[role],
    csrfToken: "csrf-de-teste",
    idleExpiresAt: "2026-10-29T12:30:00Z",
    absoluteExpiresAt: "2026-10-29T20:00:00Z"
  };
}

export function problem(status: number, code: string, message: string, details?: unknown) {
  return { status, json: { error: { code, message, requestId: "req-test", ...(details === undefined ? {} : { details }) } } };
}

/**
 * Troca o `fetch` global por um roteador de teste. As chaves são "MÉTODO /caminho" (sem `/api`).
 * Rota ausente = o teste falha, para nenhuma chamada passar despercebida.
 */
export function installFakeApi(routes: Record<string, FakeRoute | FakeReply>) {
  const calls: FakeRequest[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname.replace(/^\/api/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const request: FakeRequest = {
      method,
      path,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers,
      search: url.searchParams
    };
    calls.push(request);
    const handler = routes[`${method} ${path}`];
    if (!handler) throw new Error(`Chamada inesperada à API: ${method} ${path}`);
    const reply = typeof handler === "function" ? await handler(request) : handler;
    const status = reply.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(reply.json ?? {}), {
      status,
      headers: { "Content-Type": "application/json" }
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock, callsTo: (method: string, path: string) => calls.filter((call) => call.method === method && call.path === path) };
}
