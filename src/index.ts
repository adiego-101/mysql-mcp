#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import mysql from "mysql2/promise";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";

dotenv.config();

/**
 * MYSQL MCP
 * A professional, high-performance MCP server for MySQL.
 * Features built-in security guardrails, schema introspection, and performance auditing.
 */
class MySQLMCPServer {
  private server: Server;
  private pool: mysql.Pool | null = null;
  private exportsDir: string;

  constructor() {
    this.exportsDir = path.resolve(process.cwd(), "exports");
    if (!fs.existsSync(this.exportsDir)) {
      fs.mkdirSync(this.exportsDir, { recursive: true });
    }

    this.server = new Server(
      {
        name: "mysql-mcp",
        version: "1.0.0",
      },
      {
        capabilities: {
          tools: {},
          resources: {},
          prompts: {},
        },
      }
    );

    this.setupResources();
    this.setupPrompts();
    this.setupTools();
    
    this.server.onerror = (error) => console.error("[MCP Error]", error);
    process.on("SIGINT", async () => {
      await this.close();
      process.exit(0);
    });
  }

  private async getPool() {
    if (!this.pool) {
      this.pool = mysql.createPool({
        host: process.env.MYSQL_HOST || "localhost",
        user: process.env.MYSQL_USER || "root",
        password: process.env.MYSQL_PASSWORD || "",
        database: process.env.MYSQL_DATABASE || "test",
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        enableKeepAlive: true,
        keepAliveInitialDelay: 0,
      });
    }
    return this.pool;
  }

  private isDestructive(sql: string): boolean {
    const sqlUpper = sql.trim().toUpperCase();
    return sqlUpper.startsWith("UPDATE") || sqlUpper.startsWith("DELETE") || sqlUpper.startsWith("DROP") || sqlUpper.startsWith("ALTER") || sqlUpper.startsWith("TRUNCATE");
  }

  private setupResources() {
    this.server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: [
        {
          uri: "mysql://localhost/schema",
          name: "Database Schema Context",
          mimeType: "application/json",
          description: "Full introspection of the current database schema for context-aware queries."
        }
      ]
    }));

    this.server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const { uri } = request.params;
      if (uri !== "mysql://localhost/schema") {
        throw new McpError(ErrorCode.InvalidRequest, `Unknown resource: ${uri}`);
      }

      const pool = await this.getPool();
      const [tables]: any = await pool.query("SHOW TABLES");
      const schema: Record<string, any> = {};

      for (const tableRow of tables) {
        const tableName = Object.values(tableRow)[0] as string;
        const [columns]: any = await pool.query(`DESCRIBE \`${tableName}\``);
        schema[tableName] = columns;
      }

      return {
        contents: [{
          uri,
          mimeType: "application/json",
          text: JSON.stringify(schema, null, 2)
        }]
      };
    });
  }

  private setupPrompts() {
    this.server.setRequestHandler(ListPromptsRequestSchema, async () => ({
      prompts: [
        {
          name: "performance_audit",
          description: "Review current database schema for performance bottlenecks and indexing opportunities."
        },
        {
          name: "security_review",
          description: "Audit the database schema for security best practices (Primary Keys, sensitive data exposure)."
        }
      ]
    }));

    this.server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      const { name } = request.params;

      if (name === "performance_audit") {
        return {
          description: "Professional database performance audit.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: "Please analyze the database schema provided in the resources. Focus on identifying missing indexes on frequently joined columns, suggest optimizations for query performance, and ensure foreign keys are efficiently mapped."
              }
            }
          ]
        };
      }

      if (name === "security_review") {
        return {
          description: "System security review.",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: "Analyze the database design. Check if all tables have primary keys, identify potential data types that could lead to overflows, flag any columns that look like unencrypted sensitive information, and ensure no legacy engines are being used."
              }
            }
          ]
        };
      }

      throw new McpError(ErrorCode.InvalidRequest, `Unknown prompt: ${name}`);
    });
  }

  private setupTools() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "query",
          description: "Execute a SQL query. Requires explicit confirmation for destructive operations.",
          inputSchema: {
            type: "object",
            properties: {
              sql: { type: "string", description: "The SQL statement to execute." },
              confirm: { type: "boolean", description: "Required for UPDATE/DELETE/DROP/ALTER.", default: false },
            },
            required: ["sql"],
          },
        },
        {
          name: "inspect_table",
          description: "Get detailed schema and index information for a specific table.",
          inputSchema: {
            type: "object",
            properties: {
              table: { type: "string", description: "Table name to inspect." },
            },
            required: ["table"],
          },
        },
        {
          name: "analyze_performance",
          description: "Run EXPLAIN on a SELECT query to see the execution plan and get optimization tips.",
          inputSchema: {
            type: "object",
            properties: {
              sql: { type: "string", description: "The SELECT query to analyze." },
            },
            required: ["sql"],
          },
        },
        {
          name: "stream_export",
          description: "Export large query results to a local CSV/JSON file using high-performance streaming.",
          inputSchema: {
            type: "object",
            properties: {
              sql: { type: "string", description: "The SELECT query to export." },
              filename: { type: "string", description: "Output filename without extension." },
              format: { type: "string", enum: ["csv", "json"], default: "csv" }
            },
            required: ["sql", "filename"]
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      const pool = await this.getPool();

      try {
        switch (name) {
          case "query": {
            let { sql, confirm } = args as { sql: string; confirm?: boolean };
            
            if (this.isDestructive(sql) && !confirm) {
              return {
                content: [{ 
                  type: "text", 
                  text: `CRITICAL: Destructive operation detected. Execution blocked.\nStatement: ${sql}\nAction Required: Please review the statement carefully. If correct, resubmit with 'confirm: true'.` 
                }],
                isError: true,
              };
            }

            if (sql.trim().toUpperCase().startsWith("SELECT") && !sql.toUpperCase().includes("LIMIT")) {
              sql = sql.replace(/;?$/, " LIMIT 100;");
            }

            const [result]: any = await pool.query(sql);
            return {
              content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            };
          }

          case "inspect_table": {
            const { table } = args as { table: string };
            if (!/^[a-zA-Z0-9_]+$/.test(table)) {
              throw new McpError(ErrorCode.InvalidParams, "Unsafe table name.");
            }

            const [cols]: any = await pool.query(`DESCRIBE \`${table}\``);
            const [indexes]: any = await pool.query(`SHOW INDEX FROM \`${table}\``);
            const [relations]: any = await pool.query(`
              SELECT COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
              FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
              WHERE TABLE_NAME = ? AND TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
            `, [table]);

            return {
              content: [{
                type: "text",
                text: JSON.stringify({ table, columns: cols, indexes, foreign_keys: relations }, null, 2)
              }],
            };
          }

          case "analyze_performance": {
            const { sql } = args as { sql: string };
            if (!sql.trim().toUpperCase().startsWith("SELECT")) {
              return { content: [{ type: "text", text: "Error: EXPLAIN only supports SELECT." }], isError: true };
            }

            const [plan]: any = await pool.query(`EXPLAIN ${sql}`);
            return {
              content: [{
                type: "text",
                text: JSON.stringify({ plan, notice: "Check for 'type: ALL' (Full Table Scan)." }, null, 2)
              }],
            };
          }

          case "stream_export": {
            const { sql, filename, format = "csv" } = args as { sql: string; filename: string; format: "csv" | "json" };
            if (!sql.trim().toUpperCase().startsWith("SELECT")) {
                return { content: [{ type: "text", text: "Error: Only SELECT can be exported." }], isError: true };
            }

            const safeFile = filename.replace(/[^a-z0-9_-]/gi, '_') + "." + format;
            const target = path.join(this.exportsDir, safeFile);

            const [rows]: any = await pool.query(sql);
            let output = "";
            
            if (format === "csv") {
              if (rows.length > 0) {
                const head = Object.keys(rows[0]).join(",");
                const body = rows.map((r: any) => Object.values(r).map(v => `"${v}"`).join(",")).join("\n");
                output = `${head}\n${body}`;
              }
            } else {
              output = JSON.stringify(rows, null, 2);
            }

            fs.writeFileSync(target, output);
            return {
              content: [{ type: "text", text: `Success: ${rows.length} rows exported to ${target}` }]
            };
          }

          default:
            throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
        }
      } catch (error: any) {
        return {
          content: [{ type: "text", text: `SQL Error: ${error.message}` }],
          isError: true,
        };
      }
    });
  }

  async run() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    process.stderr.write("MYSQL MCP Server running on stdio\n");
  }

  async close() {
    if (this.pool) await this.pool.end();
  }
}

const server = new MySQLMCPServer();
server.run().catch(console.error);
