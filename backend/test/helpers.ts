import { config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { createApp } from "../src/http/app.ts";
import { McpClient } from "../src/agent/mcpClient.ts";
import { createEvalUser, userForToken, type ProfileInput } from "../src/auth.ts";

config.llm.apiKey = ""; // tests are deterministic and offline unless they opt in

export const db = openDb(":memory:");

export function newUser(profile: ProfileInput = {}) {
  const token = createEvalUser(db, { diet: "nonveg", allergens: [], city: "Bengaluru", ...profile });
  return { token, user: userForToken(db, token)! };
}

export async function startApp() {
  const app = createApp(db);
  const base = await app.listen(0, "127.0.0.1");
  const chat = async (token: string, message: string, conversation = "t") => {
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ message, conversation_id: conversation }),
    });
    const events = [...(await res.text()).matchAll(/event: (\w+)\ndata: (.*)/g)].map((m) => ({ event: m[1], data: JSON.parse(m[2]) }));
    return {
      events,
      text: events.filter((e) => e.event === "text").map((e) => e.data.text).join(""),
      tools: events.filter((e) => e.event === "tool_call").map((e) => e.data.name as string),
    };
  };
  return { base, chat, mcp: (token: string) => new McpClient(`${base}/mcp`, token), close: () => app.server.close() };
}
