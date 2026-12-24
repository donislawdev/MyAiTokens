// The MCP servers that the user added, with their tools as the user has seen them.
import type { McpServer } from '../mcp-types.ts';
import type { Database } from './database.ts';

export class Servers {
  private readonly sql: Database;
  constructor(sql: Database) {
    this.sql = sql;
  }
  // In the order in which they were added.
  list(): McpServer[] {
    return this.sql.all<{ data: string }>('SELECT data FROM servers ORDER BY rowid').map(({ data }) => JSON.parse(data));
  }
  get(id: string): McpServer | undefined {
    const row = this.sql.one<{ data: string }>('SELECT data FROM servers WHERE id=?', id);
    return row && JSON.parse(row.data);
  }
  save(server: McpServer) {
    this.sql.run('INSERT INTO servers VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', server.id, JSON.stringify(server));
  }
  remove(id: string) {
    this.sql.run('DELETE FROM servers WHERE id=?', id);
  }
}
