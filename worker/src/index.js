// myjournal Worker: routes requests to one handler per feature.
import { checkAuth } from "./lib/auth.js";
import { json, preflight } from "./lib/http.js";
import { handleAnalyze } from "./routes/chartAnalysis.js";
import { handleChat } from "./routes/chat.js";
import { handleFutures } from "./routes/futures.js";
import { handleMacro, refreshCalendar } from "./routes/macro.js";
import { handleStatus } from "./routes/status.js";
import { handleTrades } from "./routes/trades.js";
import { handleWeekReview, reviewHeaders } from "./routes/weekReview.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/private-week-review") {
      if (request.method !== "OPTIONS") {
        const denied = await checkAuth(request, env);
        if (denied) return Response.json({}, { status: denied.status, headers: reviewHeaders(request, env) });
      }
      return handleWeekReview(request, env);
    }
    if (request.method === "OPTIONS") return preflight();

    // Everything is private except the chart-analysis routes, which use ANALYZE_TOKEN.
    if (path !== "/analyze" && !path.startsWith("/analyze/")) {
      const denied = await checkAuth(request, env);
      if (denied) return json({ success: false, message: denied.message }, denied.status);
    }

    try {
      switch (path) {
        case "/session": return json({ success: true });
        case "/status": return await handleStatus(env);
        case "/macro": return await handleMacro(env);
        case "/chat": return await handleChat(request, env);
        case "/analyze":
        case "/analyze/pending":
        case "/analyze/result": return await handleAnalyze(request, env, path);
        case "/futures": return await handleFutures(url, ctx);
        case "/": return await handleTrades(url, env);
        default: return json({ success: false, message: "Not found" }, 404);
      }
    } catch (err) {
      console.error("unhandled", path, err.message);
      return json({ success: false, message: err.message }, 500);
    }
  },

  // Cron trigger (wrangler.toml): keeps the economic calendar stored in KV.
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(refreshCalendar(env));
  },
};
