import { demoClient } from "./demo";
import { Fault } from "./model";

const client = demoClient();

export async function previewRequest(path: string, options: RequestInit): Promise<Response> {
  options.signal?.throwIfAborted();
  if (path === "/config") {
    return Response.json({ demo: true, preview: true, date: "2026-12-14", days: 14 });
  }

  const route = new URL(path, location.origin);
  const method = options.method ?? "GET";
  const csv = route.pathname.endsWith("/overdue.csv");
  const requestId = crypto.randomUUID();
  try {
    const data = await client({
      method,
      path: route.pathname.slice("/api/v1".length).replace("/overdue.csv", "/overdue/export"),
      query: Object.fromEntries(route.searchParams),
      body: typeof options.body === "string" ? JSON.parse(options.body) : {},
      actor: "preview",
      id: requestId,
    });
    if (csv) {
      const { content_base64 } = data as { content_base64: string };
      const bytes = Uint8Array.from(atob(content_base64), (character) => character.charCodeAt(0));
      return new Response(bytes, { headers: { "Content-Type": "text/csv; charset=utf-8" } });
    }
    return Response.json(data, { status: route.pathname === "/api/v1/loans" ? 201 : 200 });
  } catch (error) {
    if (!(error instanceof Fault)) throw error;
    return Response.json(
      { error: { code: error.code, message: error.message, request_id: requestId } },
      { status: error.status },
    );
  }
}
