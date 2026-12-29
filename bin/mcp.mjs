#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { run, workspace, explain } from "../lib/run.mjs";
import { tools } from "../lib/tools.mjs";
import pkg from "../package.json" with { type: "json" };

const [flag, dir, ...more] = process.argv.slice(2);
let root;
try {
  if (flag !== "--dir" || more.length) throw Error();
  root = workspace(dir);
} catch {
  console.error("Usage: xlabels-mcp --dir EXISTING_DEDICATED_LOCAL_FOLDER");
  process.exit(flag === "--help" ? 0 : 1);
}
const server = new McpServer({ name: pkg.name, version: pkg.version });
let busy = false;
const reply = (text, isError = false) => ({
  content: [{ type: "text", text }],
  isError,
});
for (const [name, tool] of Object.entries(tools)) {
  server.registerTool(
    name,
    {
      description: tool.description,
      inputSchema: tool.schema,
      annotations: {
        readOnlyHint: name === "verify_label_pdf",
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      if (busy)
        return reply("One job is running. Retry after it finishes.", true);
      busy = true;
      try {
        return reply(JSON.stringify(await run(root, name, input)));
      } catch (e) {
        return reply(explain(e), true);
      } finally {
        busy = false;
      }
    },
  );
}
await server.connect(new StdioServerTransport());
