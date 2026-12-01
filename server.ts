import Fastify from "fastify";
import serve from "@fastify/static";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { calendar, Fault, type Client } from "./model.ts";
import { csvBytes, uuid, validate } from "./contract.ts";
import { demoClient } from "./demo.ts";
import { httpClient } from "./upstream.ts";
import { registerSessions } from "./session.ts";

const routes = [
  ["GET", "/config"],
  ["GET", "/books"],
  ["GET", "/readers"],
  ["GET", "/readers/:reader_id"],
  ["GET", "/loans"],
  ["POST", "/loans"],
  ["POST", "/loans/:loan_id/return"],
  ["GET", "/reports/overdue"],
  ["GET", "/reports/overdue.csv"],
] as const;
const badRequest = () => new Fault(400, "INVALID_REQUEST", "Проверьте поля и календарные даты");

export function createApp(demo = false, client: Client = demo ? demoClient(process.env.WORK_DATE) : httpClient) {
  const app = Fastify({ bodyLimit: 32768 });
  app.addHook("onRequest", async (req, res) => {
    if (req.url.startsWith("/api/")) {
      res.header("Cache-Control", "no-store");
      res.header("X-Request-Id", req.method === "POST" && uuid(req.headers["x-request-id"])
        ? req.headers["x-request-id"] : randomUUID());
    }
    if (demo && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || ""))
      throw new Fault(403, "FORBIDDEN", "Демо доступно только локально");
  });
  const { requireSession, protect } = registerSessions(app, demo);
  app.setErrorHandler((e: Error & { statusCode?: number }, req, res) => {
    const err = e instanceof Fault ? e : e.statusCode && e.statusCode < 500 ? badRequest()
      : new Fault(500, "INTERNAL_ERROR", "Внутренняя ошибка сервера");
    res.code(err.status).send({
      error: { code: err.code, message: err.message, request_id: res.getHeader("X-Request-Id") || req.id },
    });
  });
  app.setNotFoundHandler((req, res) => {
    res.code(404).send({
      error: { code: "NOT_FOUND", message: "Маршрут не найден", request_id: res.getHeader("X-Request-Id") || req.id },
    });
  });
  for (const [method, route] of routes) {
    const post = method === "POST", report = route.startsWith("/reports");
    const lookup = method === "GET" && route === "/loans";
    app.route({
      method, url: "/api/v1" + route,
      onRequest: async (req) => {
        const { session } = requireSession(req);
        if (post) {
          protect(req, session);
          if (!uuid(req.headers["x-request-id"])) throw badRequest();
        }
      },
      handler: async (req, res) => {
        const { session } = requireSession(req);
        const q = req.query as Record<string, string>;
        const body = req.body as Record<string, string>;
        const params = req.params as Record<string, string>;
        const fields = route === "/loans" ? ["book_code", "reader_id", "issue_date", "due_date"] : ["return_date"];
        const allowed = report ? ["report_date"] : lookup ? ["request_id"]
          : ["/books", "/readers"].includes(route) ? ["q"] : [];
        if (Object.entries(q).some(([key, value]) => !allowed.includes(key) || typeof value !== "string") ||
            (report && !calendar(q.report_date)) || (lookup && !uuid(q.request_id)) ||
            Object.values(params).some((value) => !value.trim() || value === "." || value === "..") ||
            (post && (!body || typeof body !== "object" || Array.isArray(body) ||
              Object.keys(body).some((key) => !fields.includes(key)) ||
              fields.some((key) => typeof body[key] !== "string" || !body[key].trim() ||
                (key.endsWith("_date") && !calendar(body[key])))))) throw badRequest();
        if (post && route === "/loans" && body.issue_date > body.due_date)
          throw new Fault(422, "INVALID_DATES", "Срок раньше даты выдачи");
        const path = lookup ? "/loans/by-request/" + q.request_id
          : route.replace(/:(\w+)/g, (_, key) => encodeURIComponent(params[key])).replace("overdue.csv", "overdue/export");
        const call = {
          method, path, query: lookup ? {} : q, body: body || {}, actor: session.actor,
          id: String(res.getHeader("X-Request-Id")),
        };
        const raw = await client(call);
        if (route.endsWith(".csv")) {
          const bytes = csvBytes(raw, q.report_date);
          return res.type("text/csv; charset=utf-8")
            .header("Content-Disposition", 'attachment; filename="overdue_' + q.report_date + '.csv"')
            .send(bytes);
        }
        return res.code(post && route === "/loans" ? 201 : 200).send(validate(call, raw));
      },
    });
  }
  app.register(serve, { root: fileURLToPath(new URL("./dist/", import.meta.url)) });
  return app;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await createApp(process.argv.includes("--demo")).listen({
    host: "127.0.0.1", port: Number(process.env.PORT || 4173),
  }));
}
