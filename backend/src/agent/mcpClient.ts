/** Genie reaches Twiggy the same way any external assistant does: JSON-RPC to /mcp with the user's token. */
export interface ToolResult { ok: boolean; data: any }

export class McpClient {
  url: string;
  token: string;
  private nextId = 1;

  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }

  private async rpc(method: string, params: unknown): Promise<any> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`MCP ${method} failed with HTTP ${res.status}`);
    const reply: any = await res.json();
    if (reply.error) throw new Error(`MCP ${method}: ${reply.error.message}`);
    return reply.result;
  }

  async listTools(): Promise<{ name: string; description: string; inputSchema: unknown }[]> {
    return (await this.rpc("tools/list", {})).tools;
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const result = await this.rpc("tools/call", { name, arguments: args });
    return { ok: !result.isError, data: result.structuredContent ?? JSON.parse(result.content[0].text) };
  }
}
