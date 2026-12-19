import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeMcp, callMcpTool, getMcpTools } from '../src/mcp.mjs';

let dir;
let originalCwd;

beforeEach(() => {
  originalCwd = process.cwd();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-mcp-test-'));
  process.chdir(dir);
});

afterEach(() => {
  closeMcp();
  process.chdir(originalCwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('stdio MCP server initializes, exposes tools, and returns tool output', async () => {
  const serverScript = `
    let buffer = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf('\\n')) >= 0) {
        const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        if (!line.trim()) continue;
        const req = JSON.parse(line);
        if (req.id == null) continue;
        let result = {};
        if (req.method === 'initialize') result = { protocolVersion: req.params.protocolVersion, capabilities: {}, serverInfo: { name: 'test', version: '1' } };
        else if (req.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Echo a string', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] };
        else if (req.method === 'tools/call') result = { content: [{ type: 'text', text: req.params.arguments.text }] };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
      }
    });
  `;
  const configPath = path.join(dir, 'mcp.json');
  fs.writeFileSync(configPath, JSON.stringify({ servers: { demo: { command: process.execPath, args: ['-e', serverScript] } } }));
  const tools = await getMcpTools(true, configPath);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].function.name, 'mcp_demo_echo');
  const result = await callMcpTool('mcp_demo_echo', { text: 'hello over stdio' });
  assert.deepEqual(result, { ok: true, text: 'hello over stdio' });
});

test('malformed MCP config fails closed without starting a process', async () => {
  const configPath = path.join(dir, 'mcp.json');
  fs.writeFileSync(configPath, '{broken json');
  const tools = await getMcpTools(true, configPath);
  assert.deepEqual(tools, []);
});
