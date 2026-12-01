import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { Fault } from "./model.ts";
import { protectedUrl } from "./upstream.ts";

const denied = () => new Fault(401, "UNAUTHENTICATED", "Требуется действующая сессия библиотекаря");
const forbidden = () => new Fault(403, "FORBIDDEN", "Действие запрещено");
const cookieName = "library_session";
type Identity = { actor: string; role: string };
type Session = Identity & { expires: number; csrf: string; scope: string; source?: string };
function getCookie(header = "", name: string) {
  return header.split(/;\s*/).find((part) => part.startsWith(name + "="))?.slice(name.length + 1);
}
export function registerSessions(app: FastifyInstance, demo: boolean) {
  const sessions = new Map<string, Session>();
  const revoked = new Map<string, number>();
  const ttl = Number(process.env.SESSION_TTL_SECONDS || 28800);
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 86400) throw Error("Invalid SESSION_TTL_SECONDS");
  const origin = process.env.WEB_ORIGIN;
  const secure = demo ? "" : "; Secure";
  const cookie = (id: string, seconds: number) =>
    cookieName + "=" + id + "; HttpOnly; SameSite=Strict; Path=/; Max-Age=" + seconds + secure;
  const current = (req: FastifyRequest) => {
    const id = getCookie(req.headers.cookie, cookieName);
    const session = id ? sessions.get(id) : undefined;
    if (session && session.expires > Date.now()) return { id: id!, session };
    if (id) sessions.delete(id);
    return null;
  };
  function requireSession(req: FastifyRequest, role = true) {
    const entry = current(req);
    if (!entry) throw denied();
    if (role && (demo ? process.env.DEMO_ROLE || "librarian" : entry.session.role) !== "librarian")
      throw forbidden();
    return entry;
  }
  function protect(req: FastifyRequest, session: Session) {
    const expected = demo ? "http://" + req.headers.host : origin;
    if (!expected || req.headers.origin !== expected || req.headers["x-csrf-token"] !== session.csrf)
      throw forbidden();
  }
  async function identity(req: FastifyRequest) {
    if (demo) return { actor: "demo-librarian", role: "librarian" };
    const { SESSION_URL, SESSION_TOKEN, SESSION_COOKIE_NAME } = process.env;
    if (!origin || !SESSION_URL || !SESSION_TOKEN || !SESSION_COOKIE_NAME ||
        !/^[\w-]+$/.test(SESSION_COOKIE_NAME) || SESSION_COOKIE_NAME === cookieName) throw denied();
    const credential = getCookie(req.headers.cookie, SESSION_COOKIE_NAME);
    if (!credential) throw denied();
    const source = createHash("sha256").update(credential).digest("hex");
    if (revoked.has(source)) throw denied();
    try {
      if (protectedUrl(origin).origin !== origin || !origin.startsWith("https://")) throw denied();
      const result = await fetch(protectedUrl(SESSION_URL), {
        headers: { cookie: SESSION_COOKIE_NAME + "=" + credential, Authorization: "Bearer " + SESSION_TOKEN },
        redirect: "error", signal: AbortSignal.timeout(3000),
      });
      if (result.ok) {
        const user = await result.json();
        if (user.active === true && typeof user.actor === "string" &&
            /^[\x21-\x7e]{1,128}$/.test(user.actor) && typeof user.role === "string")
          return { actor: user.actor, role: user.role, source };
      }
    } catch {}
    throw denied();
  }
  app.get("/api/v1/session", async (req, res) => {
    if (Object.keys(req.query as object).length) throw new Fault(400, "INVALID_REQUEST", "Лишние параметры");
    for (const [id, session] of sessions) if (session.expires <= Date.now()) sessions.delete(id);
    for (const [id, expires] of revoked) if (expires <= Date.now()) revoked.delete(id);
    let entry = current(req);
    if (!entry) {
      const user = await identity(req);
      const source = "source" in user ? user.source : undefined;
      if (typeof source === "string" && revoked.has(source)) throw denied();
      const session: Session = { ...user, source: typeof source === "string" ? source : undefined,
        csrf: randomUUID(), expires: Date.now() + ttl * 1000,
        scope: createHash("sha256").update((demo ? "demo:" : "stand:") + user.actor).digest("hex") };
      entry = { id: randomUUID(), session };
      sessions.set(entry.id, session);
      res.header("Set-Cookie", cookie(entry.id, ttl));
    }
    const { csrf, scope } = entry.session;
    return { csrf_token: csrf, operator_scope: scope, demo };
  });
  app.post("/api/v1/session/logout", async (req, res: FastifyReply) => {
    const { id, session } = requireSession(req, false);
    protect(req, session);
    if (session.source) {
      revoked.set(session.source, Date.now() + 86400_000);
      for (const [key, other] of sessions) if (other.source === session.source) sessions.delete(key);
    }
    sessions.delete(id);
    return res.header("Set-Cookie", cookie("", 0)).send({ logged_out: true });
  });
  return { requireSession, protect };
}
