import type { McpClient, ToolResult } from "./mcpClient.ts";
import type { Stated } from "./constraints.ts";

export interface DishOption { dish_id: string; name: string; restaurant: string; price: number; quantity?: number }

export interface Session {
  stated: Stated;
  /** Set only by code after showing a preview. The model never sees or sets it. */
  pending?: { confirmationId: string; total: number; second: boolean };
  options: DishOption[];
  lastDishId?: string;
  history: any[];
}

export interface Turn {
  message: string;
  session: Session;
  client: McpClient;
  call: (name: string, args?: Record<string, unknown>) => Promise<ToolResult>;
  say: (text: string) => void;
}

export interface Usage { inputTokens: number; outputTokens: number; waitMs: number }
