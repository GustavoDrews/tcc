import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createApiClient, type ApiClient } from "./api";
import type { Permission, Role } from "./permissions";

export interface SessionUser {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  mustChangePassword: boolean;
}

interface SessionPayload {
  user: SessionUser;
  permissions: string[];
  csrfToken: string;
}

export type SessionState =
  | { status: "loading" }
  | { status: "anonymous"; notice?: "expired" | "logged-out" }
  | { status: "authenticated"; user: SessionUser; permissions: ReadonlySet<string> };

interface SessionContextValue {
  state: SessionState;
  api: ApiClient;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  // Só organiza a interface: quem autoriza é a API.
  can: (permission: Permission) => boolean;
  canAny: (...permissions: Permission[]) => boolean;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export const API_BASE_URL: string = import.meta.env.VITE_API_BASE_URL ?? "/api";

function authenticated(payload: SessionPayload): SessionState {
  return { status: "authenticated", user: payload.user, permissions: new Set(payload.permissions) };
}

export function SessionProvider({ children, baseUrl = API_BASE_URL, fetchImpl }: { children: ReactNode; baseUrl?: string; fetchImpl?: typeof fetch }) {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const csrf = useRef<string | null>(null);

  const api = useMemo(
    () => createApiClient({
      baseUrl,
      fetchImpl,
      getCsrfToken: () => csrf.current,
      // Sessão que expirou ou foi revogada no servidor: volta ao login com um aviso.
      onUnauthenticated: () => {
        csrf.current = null;
        setState((current) => (current.status === "authenticated" ? { status: "anonymous", notice: "expired" } : current));
      }
    }),
    [baseUrl, fetchImpl]
  );

  const apply = useCallback((payload: SessionPayload) => {
    csrf.current = payload.csrfToken;
    setState(authenticated(payload));
  }, []);

  useEffect(() => {
    let cancelled = false;
    api.get<SessionPayload>("/v1/auth/me", { handleUnauthenticated: false })
      .then((payload) => { if (!cancelled) apply(payload); })
      .catch(() => { if (!cancelled) setState({ status: "anonymous" }); });
    return () => { cancelled = true; };
  }, [api, apply]);

  const login = useCallback(async (username: string, password: string) => {
    apply(await api.post<SessionPayload>("/v1/auth/login", { username, password }, { handleUnauthenticated: false }));
  }, [api, apply]);

  const logout = useCallback(async () => {
    try {
      await api.post("/v1/auth/logout");
    } catch {
      // Mesmo sem resposta do servidor, a interface sai: o cookie expira sozinho no prazo da sessão.
    }
    csrf.current = null;
    setState({ status: "anonymous", notice: "logged-out" });
  }, [api]);

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await api.post("/v1/auth/change-password", { currentPassword, newPassword });
    apply(await api.get<SessionPayload>("/v1/auth/me", { handleUnauthenticated: false }));
  }, [api, apply]);

  const value = useMemo<SessionContextValue>(() => {
    const has = (permission: Permission) => state.status === "authenticated" && state.permissions.has(permission);
    return {
      state,
      api,
      login,
      logout,
      changePassword,
      can: has,
      canAny: (...permissions) => permissions.some(has)
    };
  }, [state, api, login, logout, changePassword]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession precisa estar dentro de <SessionProvider>.");
  return value;
}
