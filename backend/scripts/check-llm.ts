/** One real request with Genie's tool definitions, to confirm the key, URL and model work. */
import { config, llmConfigured } from "../src/config.ts";
import { modelTools, requestCompletion } from "../src/agent/llm.ts";
import { TOOLS } from "../src/mcp/tools.ts";

if (!llmConfigured()) {
  console.error("Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL in .env first.");
  process.exit(1);
}
try {
  const res = await requestCompletion({
    model: config.llm.model,
    messages: [{ role: "user", content: "Find me a masala dosa. Use a tool." }],
    tools: modelTools(TOOLS),
    max_tokens: 200,
  }, { inputTokens: 0, outputTokens: 0, waitMs: 0 });
  const reply: any = await res.json();
  const call = reply.choices?.[0]?.message?.tool_calls?.[0]?.function;
  console.log(call ? `OK: ${config.llm.model} called ${call.name}` : `The model answered without calling a tool. Try another model.`);
  process.exit(call ? 0 : 1);
} catch (error: any) {
  console.error(error.message);
  process.exit(1);
}
