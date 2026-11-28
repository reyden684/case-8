import Fastify from "fastify";
import serve from "@fastify/static";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { calendar, Fault, type Client } from "./model.ts";
import { demoClient } from "./demo.ts";
import { httpClient } from "./upstream.ts";
export function createApp(
  demo = false,
  client: Client = demo ? demoClient() : httpClient,
) {
  const app = Fastify({ bodyLimit: 32768 });
  const demoSessions = new Map<string, number>(),
    env = process.env;
  const date = env.WORK_DATE || (demo ? "2026-12-14" : ""),
    days = Number(env.LOAN_DAYS || (demo ? 14 : NaN));
  const config = { demo, date, days };
  const sessions = async (cookie = "") => {
    if (demo)
      return (demoSessions.get(
        cookie
          .split(/;\s*/)
          .find((c) => c.startsWith("library_demo="))
          ?.slice("library_demo=".length) || "",
      ) || 0) > Date.now()
        ? { actor: "demo-librarian", role: env.DEMO_ROLE || "librarian" }
        : null;
    if (!env.SESSION_URL || !env.SESSION_TOKEN || !cookie) return null;
    try {
      const res = await fetch(env.SESSION_URL, {
        headers: { cookie, Authorization: "Bearer " + env.SESSION_TOKEN },
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const user = await res.json();
        if (
          typeof user.actor === "string" &&
          user.actor &&
          user.active === true
        )
          return user;
      }
    } catch {}
    return null;
  };
  app.addHook("onRequest", async (req, reply) => {
    if (
      demo &&
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "")
    )
      throw new Fault(403, "FORBIDDEN", "Демо доступно только локально");
    if (req.url.startsWith("/api/") || req.url === "/config")
      reply.header("Cache-Control", "no-store");
  });
  app.get("/config", async (req, res) => {
    if (demo) {
      for (const [id, expires] of demoSessions)
        if (expires <= Date.now()) demoSessions.delete(id);
      const token = randomUUID();
      demoSessions.set(token, Date.now() + 8 * 3600000);
      res.header(
        "Set-Cookie",
        "library_demo=" +
          token +
          "; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800",
      );
    }
    const user = demo
      ? { role: env.DEMO_ROLE || "librarian" }
      : await sessions(req.headers.cookie);
    if (!user)
      throw new Fault(401, "UNAUTHENTICATED", "Требуется вход библиотекаря");
    if (user.role !== "librarian")
      throw new Fault(403, "FORBIDDEN", "Требуется роль библиотекаря");
    if (!calendar(date) || !Number.isInteger(days) || days < 0)
      throw new Fault(
        503,
        "SERVICE_UNAVAILABLE",
        "Требуется настройка рабочего календаря",
      );
    return config;
  });
  app.setErrorHandler((e: Error & { statusCode?: number }, req, res) => {
    const err =
      e instanceof Fault
        ? e
        : e.statusCode && e.statusCode < 500
          ? new Fault(400, "INVALID_REQUEST", "Неверный формат запроса")
          : new Fault(500, "INTERNAL_ERROR", "Внутренняя ошибка сервера");
    res
      .code(err.status)
      .send({
        error: {
          code: err.code,
          message: err.message,
          request_id: res.getHeader("X-Request-Id") || req.id,
        },
      });
  });
  const routes = [
    "/books",
    "/readers",
    "/readers/:reader_id",
    "/loans",
    "/loans/:loan_id/return",
    "/reports/overdue",
    "/reports/overdue.csv",
  ];
  for (const route of routes) {
    const post = route.startsWith("/loans"),
      report = route.startsWith("/reports");
    app.route({
      method: post ? "POST" : "GET",
      url: "/api/v1" + route,
      onRequest: async (req, res) => {
        res.header("X-Request-Id", randomUUID());
        const user = await sessions(req.headers.cookie);
        if (!user)
          throw new Fault(
            401,
            "UNAUTHENTICATED",
            "Сессия истекла. Выполните вход",
          );
        if (user.role !== "librarian")
          throw new Fault(403, "FORBIDDEN", "Требуется роль библиотекаря");
        req.headers["x-actor-id"] = user.actor;
      },
      handler: async (req, res) => {
        const q = req.query as Record<string, string>,
          body = (req.body ?? {}) as Record<string, string>;
        const fields =
          route === "/loans"
            ? ["book_code", "reader_id", "issue_date", "due_date"]
            : post
              ? ["return_date"]
              : [];
        const allowed = report
          ? ["report_date"]
          : ["/books", "/readers"].includes(route)
            ? ["q"]
            : [];
        if (
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).some((k) => !fields.includes(k)) ||
          fields.some(
            (k) =>
              typeof body[k] !== "string" ||
              !body[k].trim() ||
              (k.endsWith("_date") && !calendar(body[k])),
          ) ||
          Object.keys(q).some(
            (k) => !allowed.includes(k) || typeof q[k] !== "string",
          ) ||
          (report && !calendar(q.report_date))
        )
          throw new Fault(
            400,
            "INVALID_REQUEST",
            "Проверьте поля и календарные даты",
          );
        const path = route
          .replace(/:(\w+)/g, (_, k) =>
            encodeURIComponent((req.params as Record<string, string>)[k]),
          )
          .replace("overdue.csv", "overdue/export");
        const result = await client({
          method: req.method,
          path,
          query: q,
          body,
          actor: String(req.headers["x-actor-id"]),
          id: String(res.getHeader("X-Request-Id")),
        });
        if (route.endsWith(".csv"))
          return res
            .type("text/csv; charset=utf-8")
            .header(
              "Content-Disposition",
              'attachment; filename="overdue_' + q.report_date + '.csv"',
            )
            .send(
              Buffer.from(
                (result as { content_base64: string }).content_base64,
                "base64",
              ),
            );
        return res.code(route === "/loans" ? 201 : 200).send(result);
      },
    });
  }
  app.register(serve, {
    root: fileURLToPath(new URL("./dist/", import.meta.url)),
  });
  return app;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const app = createApp(process.argv.includes("--demo"));
  console.log(
    await app.listen({
      host: "127.0.0.1",
      port: Number(process.env.PORT || 4173),
    }),
  );
}
