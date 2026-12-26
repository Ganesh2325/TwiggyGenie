# Free setup, step by step

Free-tier terms were checked in December 2026. Providers change them, so re-check if something stops working.

| What | Needed? | Where it comes from | Where it goes |
| --- | --- | --- | --- |
| Gemini API key | For Genie's model (optional to run) | https://aistudio.google.com/apikey | `.env` locally, Render environment variables online |
| MCP token | For Claude, Cursor or Inspector | Your own app (no third party) | The MCP client's config |
| Render account | To put it online | https://render.com | — |
| Uptime monitor | To stop the free server sleeping | https://uptimerobot.com or https://cron-job.org | — |

Never commit a key. `.env` is git-ignored.

## 1. Run it on your computer

1. Install Node.js 24 or newer from https://nodejs.org.
2. `git clone https://github.com/Ganesh2325/TwiggyGenie.git && cd TwiggyGenie`
3. `npm start`, then open http://localhost:3000. No `npm install` is needed.

## 2. Add the free model

1. Sign in at https://aistudio.google.com/apikey and choose **Create API key**. Do not enable billing.
2. Copy `.env.example` to `.env` and set:
   ```ini
   LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
   LLM_API_KEY=paste-your-key
   LLM_MODEL=gemini-3.5-flash-lite
   ```
3. `npm run check:llm` should print `OK: ...`. If the model name is rejected, copy a current Flash-Lite name from AI Studio.
4. `npm run eval -- --llm` measures success, latency and tokens. It waits out rate limits, so it takes several minutes and uses a good part of one day's free quota.

Free-tier prompts may be used by Google to improve its products, so do not type real personal details into demos.

If the quota runs out, Genie keeps working with its deterministic planner.

## 3. Put it online

1. Sign up at https://render.com with GitHub.
2. **New → Blueprint**, pick `TwiggyGenie`.
3. Enter `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` when asked.
4. Open `https://<your-service>.onrender.com/api/health`. `"llm"` shows the model name.

## 4. Keep it awake until February

A free Render service sleeps after 15 minutes without traffic and takes about a minute to wake. Its disk is temporary, so **accounts and orders are erased** when it sleeps, restarts or redeploys. The restaurant data reloads by itself.

Add a monitor that requests `/api/health` every 10 minutes. One service running all month fits inside the free 750 hours. Run only one free service in that Render workspace.

Check the site weekly, and again just before judging.

## 5. Connect an AI assistant

Sign in to your deployed app, choose **Connect an AI assistant**, and paste the shown block into Cursor's `~/.cursor/mcp.json`. See the README for Claude Desktop and MCP Inspector.
