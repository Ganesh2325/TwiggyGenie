import { config, llmConfigured } from "./config.ts";
import { openDb } from "./db.ts";
import { connectNeon } from "./neon.ts";
import { createApp } from "./http/app.ts";
import { startSimulator } from "./commerce/orders.ts";

const db = openDb(config.dbPath);
const neon = config.databaseUrl ? await connectNeon(db, config.databaseUrl) : null;
startSimulator(db);
const app = createApp(db);
await app.listen(config.port);
console.log(`Twiggy Genie on http://localhost:${config.port}  (MCP at /mcp)`);
console.log(llmConfigured() ? `Genie LLM: ${config.llm.model}` : "Genie LLM: not configured, using the deterministic planner");

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => {
  if (neon) await neon.close();
  db.close();
  process.exit(0);
});
