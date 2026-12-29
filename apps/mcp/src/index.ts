#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { OpenClmClient } from './api.js';
import { loadConfig } from './config.js';
import { createHttpServer } from './http.js';
import { createMcpServer } from './server.js';
import { Tickets } from './tickets.js';

const config = loadConfig();

if (process.argv.includes('--stdio')) {
  const client = new OpenClmClient(config.apiUrl, config.apiToken);
  const server = createMcpServer({ client, subject: 'local', config, tickets: new Tickets(config.confirmSecret) });
  await server.connect(new StdioServerTransport());
} else {
  createHttpServer(config).listen(config.port, config.host, () => {
    console.log(`OpenCLM MCP listening on ${config.publicUrl}/mcp (sign-in: ${config.auth})`);
  });
}
