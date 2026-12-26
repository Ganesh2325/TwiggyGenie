/**
 * Genie's turn loop. The model (or rule planner) only fills the cart. Everything that spends money is here,
 * in code: the preview is always shown, and place_order runs only on the user's own "yes".
 */
import { config, llmConfigured } from "../config.ts";
import { McpClient, type ToolResult } from "./mcpClient.ts";
import { extractStated, isNo, isYes, mergeStated } from "./constraints.ts";
import { planWithRules } from "./planner.ts";
import { planWithLlm } from "./llm.ts";
import type { Session, Turn, Usage } from "./session.ts";

export interface ChatInput {
  userId: string;
  conversationId: string;
  message: string;
  token: string;
  mcpUrl: string;
  emit: (event: string, data: unknown) => void;
}

const MAX_SESSIONS = 2000;
const CONSTRAINED = new Set(["search_restaurants", "get_menu", "add_to_cart", "preview_order"]);

export class Genie {
  private sessions = new Map<string, Session>();
  private queue = new Map<string, Promise<void>>();

  private session(key: string): Session {
    let s = this.sessions.get(key);
    if (!s) {
      if (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
      this.sessions.set(key, (s = { stated: { allergens: [] }, options: [], history: [] }));
    }
    return s;
  }

  /** Turns of one conversation run one at a time, so two quick "yes" messages cannot race. */
  chat(input: ChatInput): Promise<void> {
    const key = `${input.userId}:${input.conversationId}`;
    const next = (this.queue.get(key) ?? Promise.resolve()).catch(() => {}).then(() => this.turn(key, input));
    this.queue.set(key, next);
    return next.finally(() => this.queue.get(key) === next && this.queue.delete(key));
  }

  private async turn(key: string, { message, token, mcpUrl, emit }: ChatInput): Promise<void> {
    const started = Date.now();
    const session = this.session(key);
    const client = new McpClient(mcpUrl, token);
    const usage: Usage = { inputTokens: 0, outputTokens: 0, waitMs: 0 };
    let toolCalls = 0;
    let reply = "";
    let cartTouched = false;
    let planner = llmConfigured() ? "llm" : "rules";
    const say = (text: string) => { reply += text; emit("text", { text }); };
    const line = (text: string) => say(reply && !reply.endsWith("\n") ? `\n${text}` : text);

    const call = async (name: string, args: Record<string, unknown> = {}): Promise<ToolResult> => {
      const finalArgs = this.enforce(session, name, args);
      const id = ++toolCalls;
      emit("tool_call", { id, name, args: finalArgs });
      const t0 = Date.now();
      let result: ToolResult;
      if (name === "place_order" && !session.pending) {
        result = { ok: false, data: { error: "FORBIDDEN", message: "only the user's confirmation can place an order" } };
      } else if (name === "cancel_order" && !/cancel/i.test(message)) {
        result = { ok: false, data: { error: "FORBIDDEN", message: "the user did not ask to cancel" } };
      } else {
        result = await client.call(name, finalArgs);
      }
      emit("tool_result", { id, name, ok: result.ok, ms: Date.now() - t0, summary: summarize(name, result), data: result.data });
      if (name === "add_to_cart" && result.ok) cartTouched = true;
      return result;
    };

    session.stated = mergeStated(session.stated, extractStated(message));
    const turn: Turn = { message, session, client, call, say };

    if (session.pending && isYes(message)) {
      await this.confirm(session, call, line, emit);
    } else if (session.pending && isNo(message)) {
      session.pending = undefined;
      line("Okay, I have not placed the order. Your cart is still saved.");
    } else if (isYes(message)) {
      line("There is nothing waiting to be confirmed. What would you like to order?");
    } else {
      // Any other message voids the old preview. A fresh one is shown below if it is still relevant.
      const hadPending = Boolean(session.pending);
      const optionsBefore = session.options;
      session.pending = undefined;
      if (planner === "llm") {
        try {
          await planWithLlm(turn, usage);
        } catch (error: any) {
          console.error("LLM planner failed, using rules:", error.message);
          planner = "rules (LLM unavailable)";
          if (!cartTouched) await planWithRules(turn);
        }
      } else {
        await planWithRules(turn);
      }
      // Re-preview after a failed or read-only edit so "yes" still has a visible referent. Not after new
      // alternatives were offered: "yes" could then be read as agreeing to one of those.
      if (cartTouched || (hadPending && session.options === optionsBefore)) await this.preview(session, call, line, emit);
    }

    session.history.push({ role: "user", content: message }, { role: "assistant", content: reply });
    session.history.splice(0, Math.max(0, session.history.length - 12));
    const cost = (usage.inputTokens * config.llm.priceIn + usage.outputTokens * config.llm.priceOut) / 1e6;
    emit("metrics", { planner, tool_calls: toolCalls, latency_ms: Date.now() - started, ...usage, cost_usd: cost });
  }

  /** Attaches the user's stated limits to tool calls, overriding whatever the planner passed. */
  private enforce(session: Session, name: string, args: Record<string, unknown>): Record<string, unknown> {
    if (!CONSTRAINED.has(name)) return args;
    const { diet, allergens, maxTotal, maxEta } = session.stated;
    const out = { ...args };
    if (diet) out.diet = diet;
    if (allergens.length) out.exclude_allergens = [...new Set([...((args.exclude_allergens as string[]) ?? []), ...allergens])];
    if (maxTotal && name !== "get_menu") out.max_total = Math.min(Number(args.max_total ?? Infinity), maxTotal);
    if (maxEta && (name === "search_restaurants" || name === "preview_order"))
      out.max_eta_minutes = Math.min(Number(args.max_eta_minutes ?? Infinity), maxEta);
    return out;
  }

  private async preview(session: Session, call: Turn["call"], line: (t: string) => void, emit: ChatInput["emit"]) {
    const cart = await call("view_cart");
    if (!cart.ok || !cart.data.items.length) return;
    const res = await call("preview_order");
    if (!res.ok) return line(`I can't check this out yet: ${res.data.message}.`);
    const p = res.data;
    session.pending = { confirmationId: p.confirmation_id, total: p.total, second: false };
    emit("preview", p);
    const items = p.items.map((i: any) => `${i.quantity} × ${i.name} (₹${i.line_total})`).join(", ");
    const warning = p.requires_second_confirmation ? ` Note: ${p.second_confirmation_reasons.join(" and ")}, so I will ask you twice.` : "";
    line(`Preview from ${p.restaurant.name}: ${items}. Total ₹${p.total}, about ${p.eta_minutes} min to ${p.delivery_address}.${warning}\nReply "yes" to place the order.`);
  }

  private async confirm(session: Session, call: Turn["call"], line: (t: string) => void, emit: ChatInput["emit"]) {
    const pending = session.pending!;
    const res = await call("place_order", { confirmation_id: pending.confirmationId });
    if (res.ok) {
      session.pending = undefined;
      session.stated = { allergens: session.stated.allergens, diet: session.stated.diet }; // price and time limits were per order
      emit("order", res.data);
      return line(`Order placed with ${res.data.restaurant.name} for ₹${res.data.total}. It should arrive in about ${res.data.eta_minutes} min.`);
    }
    if (res.data.error === "SECOND_CONFIRMATION_REQUIRED") {
      session.pending = { confirmationId: res.data.confirmation_id, total: pending.total, second: true };
      return line(`Please confirm once more: ${res.data.reasons.join(" and ")}. Reply "yes" to place it, or "no" to stop.`);
    }
    session.pending = undefined;
    line(`I did not place the order: ${res.data.message}.`);
    if (res.data.error === "CONFIRMATION_EXPIRED" || res.data.error === "CART_CHANGED") await this.preview(session, call, line, emit);
  }
}

function summarize(name: string, r: ToolResult): string {
  if (!r.ok) return `${r.data.error}: ${r.data.message}`;
  const d = r.data;
  if (name === "search_restaurants") return `${d.total_restaurants} restaurants, ${d.dishes_hidden_for_safety} unsafe dishes hidden`;
  if (name === "get_menu") return `${d.dishes.length} safe dishes, ${d.hidden_for_safety} hidden`;
  if (name === "add_to_cart" || name === "view_cart") return `${d.items.length} item(s), ₹${d.total}`;
  if (name === "preview_order") return `₹${d.total}, ${d.eta_minutes} min`;
  if (name === "track_order") return `${d.orders.length} order(s)`;
  return d.status;
}
