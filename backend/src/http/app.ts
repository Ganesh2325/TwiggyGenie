import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import {
  addChatMessage, createChat, deleteChat, editChatMessage, ensureChat,
  listChatLogs, listChatMessages, listChats, logChatInput, renameChat, type DB,
} from "../db.ts";
import { cities, createEvalUser, login, revokeToken, signup, issueToken, updateProfile, userForToken, type User } from "../auth.ts";
import { config, llmConfigured } from "../config.ts";
import { AppError } from "../errors.ts";
import { menu, search } from "../commerce/catalog.ts";
import { addToCart, clearCart, viewCart } from "../commerce/cart.ts";
import { cancelOrder, getOrder, listOrders, orderEvents, placeOrder, previewOrder } from "../commerce/orders.ts";
import { createGroupLink, groupAdd, groupView, suggestions } from "../commerce/extras.ts";
import { handleMessage, PROTOCOL_VERSIONS } from "../mcp/server.ts";
import { Genie } from "../agent/genie.ts";
import { bearer, originAllowed, rateLimit, readJson, requestToken, send, sessionCookie } from "./util.ts";

const STATIC: Record<string, [string, string]> = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/styles.css": ["styles.css", "text/css"],
  "/group.js": ["group.js", "text/javascript"],
};

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function serveStatic(res: any, file: string, type: string): void {
  res.writeHead(200, { "content-type": `${type}; charset=utf-8`, ...SECURITY_HEADERS });
  res.end(readFileSync(new URL(`../../../frontend/${file}`, import.meta.url)));
}

function openEventStream(res: any): (event: string, data: unknown) => void {
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
  res.write(": connected\n\n");
  return (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function createApp(db: DB) {
  const genie = new Genie();
  let selfUrl = "";

  function authenticate(req: any): { user: User; token: string } {
    const token = requestToken(req);
    const user = token && userForToken(db, token);
    if (!user) throw new AppError("UNAUTHENTICATED", "log in first", 401);
    return { user, token: token! };
  }

  async function mcp(req: any, res: any): Promise<void> {
    if (!originAllowed(req)) return send(res, 403, { error: "origin not allowed" });
    // The MCP endpoint accepts bearer tokens only, never cookies.
    const token = bearer(req);
    const user = token && userForToken(db, token);
    if (!user) return send(res, 401, { error: "missing or invalid bearer token" }, { "www-authenticate": 'Bearer realm="twiggy"' });
    if (req.method !== "POST") return send(res, 405, { error: "use POST" }, { allow: "POST" });
    const version = req.headers["mcp-protocol-version"];
    if (version && !PROTOCOL_VERSIONS.includes(version)) return send(res, 400, { error: `unsupported protocol version ${version}` });

    let body;
    try {
      body = await readJson(req);
    } catch (error: any) {
      return send(res, error.status ?? 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: error.message } });
    }
    // Batches exist in the 2025-03-26 revision only; cap their size.
    const batch = Array.isArray(body);
    if (batch && (body.length === 0 || body.length > 20)) return send(res, 400, { error: "batch must have 1 to 20 messages" });
    const replies = (batch ? body : [body]).map((m: any) => handleMessage(db, user, m)).filter(Boolean);
    if (!replies.length) return send(res, 202);
    send(res, 200, batch ? replies : replies[0]);
  }

  async function api(req: any, res: any, url: URL): Promise<void> {
    const { pathname } = url;
    const route = `${req.method} ${pathname}`;
    if (req.method !== "GET" && !originAllowed(req)) throw new AppError("FORBIDDEN", "origin not allowed", 403);
    const body = () => readJson(req);
    const started = (token: string) => send(res, 200, { token }, { "set-cookie": sessionCookie(req, token) });

    if (pathname === "/api/health" && (req.method === "GET" || req.method === "HEAD")) {
      if (req.method === "HEAD") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end();
        return;
      }
      return send(res, 200, { ok: true, llm: llmConfigured() ? config.llm.model : null });
    }
    if (route === "GET /api/cities") return send(res, 200, cities(db).map((c) => c.city));
    if (route === "GET /api/chat/logs") return send(res, 200, listChatLogs(db, Number(url.searchParams.get("limit") ?? 100)));
    if (route === "POST /api/auth/signup") {
      rateLimit(req, "auth", 20);
      const b = await body();
      return started(signup(db, b.email, b.password, b));
    }
    if (route === "POST /api/auth/login") {
      rateLimit(req, "auth", 20);
      const b = await body();
      return started(login(db, b.email, b.password));
    }
    if (route === "POST /api/eval/token") {
      if (!config.evalTokenEnabled) throw new AppError("NOT_FOUND", "disabled", 404);
      rateLimit(req, "eval", 120);
      return send(res, 200, { token: createEvalUser(db, await body()) });
    }

    const group = /^\/api\/group\/([\w-]{8,20})(\/items)?$/.exec(pathname);
    if (group) {
      rateLimit(req, "group", 120);
      const b = req.method === "POST" ? await body() : null;
      if (req.method === "POST" && !group[2])
        return send(res, 200, groupView(db, group[1], { diet: b.diet, allergens: b.allergens }));
      if (req.method === "POST")
        return send(res, 200, groupAdd(db, group[1], String(b.name ?? ""), String(b.dish_id), Number(b.quantity ?? 1),
          { diet: b.diet, allergens: b.allergens }));
    }

    const { user, token } = authenticate(req);
    if (route === "POST /api/auth/logout") {
      revokeToken(db, token);
      return send(res, 200, { ok: true }, { "set-cookie": sessionCookie(req, "", 0) });
    }
    if (route === "GET /api/me") return send(res, 200, user);
    if (route === "PUT /api/me") return send(res, 200, updateProfile(db, user, await body()));
    if (route === "POST /api/me/token") return send(res, 200, { token: issueToken(db, user.id) });

    if (route === "GET /api/restaurants") {
      const q = Object.fromEntries(url.searchParams);
      const number = (k: string) => (q[k] ? Number(q[k]) : undefined);
      return send(res, 200, search(db, user, {
        query: q.query, cuisine: q.cuisine, veg_only: q.veg_only === "true", max_price: number("max_price"),
        min_rating: number("min_rating"), max_eta_minutes: number("max_eta_minutes"), limit: number("limit") ?? 20,
      }));
    }
    const menuMatch = /^\/api\/restaurants\/(\w+)\/menu$/.exec(pathname);
    if (menuMatch && req.method === "GET")
      return send(res, 200, menu(db, user, menuMatch[1], { include_blocked: true }));

    if (route === "GET /api/cart") return send(res, 200, viewCart(db, user));
    if (route === "POST /api/cart/items") {
      const b = await body();
      return send(res, 200, addToCart(db, user, {
        dish_id: String(b.dish_id), quantity: b.quantity, mode: b.mode === "set" ? "set" : "add", replace_cart: b.replace_cart === true,
      }));
    }
    if (route === "DELETE /api/cart") {
      clearCart(db, user);
      return send(res, 200, viewCart(db, user));
    }
    if (route === "POST /api/orders/preview") return send(res, 200, previewOrder(db, user));
    if (route === "POST /api/orders") return send(res, 201, placeOrder(db, user, String((await body()).confirmation_id)));
    if (route === "GET /api/orders") return send(res, 200, listOrders(db, user));
    if (route === "GET /api/orders/stream") {
      const emit = openEventStream(res);
      const listener = (e: any) => e.userId === user.id && emit("status", e.order);
      orderEvents.on("status", listener);
      const keepAlive = setInterval(() => res.write(": ping\n\n"), 25_000);
      res.on("close", () => { clearInterval(keepAlive); orderEvents.off("status", listener); });
      return;
    }
    const orderMatch = /^\/api\/orders\/([\w-]+)(\/cancel)?$/.exec(pathname);
    if (orderMatch && req.method === "GET" && !orderMatch[2]) return send(res, 200, getOrder(db, user, orderMatch[1]));
    if (orderMatch && req.method === "POST" && orderMatch[2]) return send(res, 200, cancelOrder(db, user, orderMatch[1]));

    if (route === "GET /api/suggestions") return send(res, 200, suggestions(db, user));
    if (route === "POST /api/group") {
      const code = createGroupLink(db, user);
      return send(res, 200, { code, url: `${config.publicUrl || ""}/g/${code}` });
    }
    if (route === "GET /api/chats") return send(res, 200, listChats(db, user.id));
    if (route === "POST /api/chats") {
      const b = await body();
      return send(res, 201, createChat(db, user.id, typeof b.title === "string" ? b.title : "New chat"));
    }
    const chatMsgMatch = /^\/api\/chats\/([\w-]+)\/messages(?:\/([\w-]+))?$/.exec(pathname);
    if (chatMsgMatch) {
      const [, chatId, msgId] = chatMsgMatch;
      if (req.method === "GET" && !msgId) return send(res, 200, listChatMessages(db, user.id, chatId));
      if (req.method === "PATCH" && msgId) {
        const b = await body();
        const ok = editChatMessage(db, user.id, chatId, msgId, String(b.content ?? ""));
        if (!ok) throw new AppError("NOT_FOUND", "message not found or invalid", 404);
        return send(res, 200, { ok: true });
      }
    }
    const chatMatch = /^\/api\/chats\/([\w-]+)$/.exec(pathname);
    if (chatMatch) {
      const chatId = chatMatch[1];
      if (req.method === "PATCH") {
        const b = await body();
        const updated = renameChat(db, user.id, chatId, String(b.title ?? ""));
        if (!updated) throw new AppError("INVALID_TITLE", "enter a valid chat title");
        return send(res, 200, updated);
      }
      if (req.method === "DELETE") {
        deleteChat(db, user.id, chatId);
        return send(res, 200, { ok: true });
      }
    }

    if (route === "POST /api/chat") {
      rateLimit(req, `chat:${user.id}`, 60);
      const b = await body();
      const message = String(b.message ?? "").trim().slice(0, 1000);
      if (!message) throw new AppError("EMPTY_MESSAGE", "type a message");
      const conversationId = String(b.conversation_id ?? "default").slice(0, 64);
      ensureChat(db, user.id, conversationId, message);
      const userMsg = addChatMessage(db, user.id, conversationId, "user", message);
      logChatInput(db, user.id, conversationId, message);
      const emit = openEventStream(res);
      emit("user_msg", { id: userMsg.id });
      let botReply = "";
      const trackedEmit = (event: string, data: any) => {
        if (event === "text" && typeof data?.text === "string") botReply += data.text;
        emit(event, data);
      };
      try {
        await genie.chat({ userId: user.id, conversationId,
          message, token, mcpUrl: `${selfUrl}/mcp`, emit: trackedEmit });
        if (botReply.trim()) {
          addChatMessage(db, user.id, conversationId, "bot", botReply.trimStart());
        }
      } catch (error) {
        console.error("chat failed", error);
        emit("error", { message: "Genie hit a problem. Please try again." });
      }
      emit("done", {});
      res.end();
      return;
    }
    throw new AppError("NOT_FOUND", "no such endpoint", 404);
  }

  const server = createServer(async (req: any, res: any) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/mcp") return await mcp(req, res);
      if (url.pathname.startsWith("/api/")) return await api(req, res, url);
      if (req.method === "GET" && STATIC[url.pathname]) return serveStatic(res, ...STATIC[url.pathname]);
      if (req.method === "GET" && /^\/g\/[\w-]+$/.test(url.pathname)) return serveStatic(res, "group.html", "text/html");
      send(res, 404, { error: "NOT_FOUND" });
    } catch (error: any) {
      if (!(error instanceof AppError)) console.error(error);
      if (res.headersSent) return res.end();
      if (error instanceof AppError) send(res, error.status, { error: error.code, message: error.message, ...error.details });
      else send(res, 500, { error: "INTERNAL", message: "something went wrong" });
    }
  });

  return {
    server,
    /** Starts listening and returns the base URL Genie uses to reach the MCP endpoint. */
    listen(port: number, host = "0.0.0.0"): Promise<string> {
      return new Promise((resolve) => server.listen(port, host, () => {
        selfUrl = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve(selfUrl);
      }));
    },
  };
}
