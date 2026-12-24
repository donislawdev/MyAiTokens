// MCP servers as this app keeps them.
import type { Command, JsonSchema } from './types.ts';

// A program of somebody else on this computer that offers tools to the model. The user adds it, and starts it that way.
export interface McpServer {
  id: string;
  // Chosen by the user. The model sees a tool as name__tool.
  name: string;
  command: Command;
  // Only the names of the values it needs. The values are with the saved keys.
  secrets: string[];
  // Whether new conversations get its tools. When it is off, no conversation can use them.
  on: boolean;
  tools: McpTool[];
  // It has more tools than this app reads.
  more?: boolean;
  // It is one of the older kind, which begins with a handshake.
  handshake?: boolean;
}
export interface McpTool {
  name: string;
  description: string;
  schema: JsonSchema;
  // Of everything that the server says about the tool. It tells when the server says something else than what the user has seen.
  fingerprint: string;
  on: boolean;
  // Runs without a question.
  always?: boolean;
  // Why the user has to look at it before it can be used.
  news?: 'new' | 'changed';
  warning?: string;
  // Why no model can use it.
  problem?: string;
}
