import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

// Home must be set before config.mjs is evaluated.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-mem-test-'));
const { cfg, state, SESS_DIR, HOME } = await import('../src/config.mjs');
const { LIMITS, boundText, memPressure, heapUsed } = await import('../src/memory.mjs');
const { trimHistory, trimSession, saveSession, listSessions, findRecentSession, loadSession, repairHistory } = await import('../src/session.mjs');
const { chatStream, ctxLenFor } = await import('../src/api.mjs');
const { runTurn, compact } = await import('../src/agent.mjs');
const { execTool, expandMentions, run, undo } = await import('../src/tools.mjs');
const { getMcpTools, closeMcp } = await import('../src/mcp.mjs');
const { wire } = await import('../src/http.mjs');

function inTmp(fn) {
  const old = process.cwd(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ishcode-mem-'));
  process.chdir(dir);
  return Promise.resolve().then(() => fn(dir)).finally(() => {
    process.chdir(old);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}
function withCfg(values, fn) {
  const saved = { ...cfg };
  Object.assign(cfg, values);
  return Promise.resolve().then(fn).finally(() => Object.assign(cfg, saved));
}
async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try { await fn(url); } finally { await new Promise(r => server.close(r)); }
}
const sse = delta => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`;

test('history trimming bounds messages AND characters while preserving tool_call/result pairs', () => {
  const messages = [{ role: 'user', content: 'start' }];
  for (let i = 0; i < 150; i++) {
    messages.push({ role: 'assistant', content: 'thinking', tool_calls: [{ id: 'c' + i, type: 'function', function: { name: 'bash', arguments: '{"command":"echo hi"}' } }] });
    messages.push({ role: 'tool', tool_call_id: 'c' + i, content: 'x'.repeat(60000) });
  }
  const t = trimHistory(messages);
  assert.ok(t.length <= LIMITS.MAX_HISTORY_MSGS, `messages: ${t.length}`);
  const chars = JSON.stringify(t).length;
  assert.ok(chars <= LIMITS.MAX_HISTORY_CHARS + 4000, `chars: ${chars}`);
  assert.equal(t.filter(m => m.role === 'tool').length, t.filter(m => m.tool_calls).length);
  const calls = new Set(t.filter(m => m.tool_calls).flatMap(m => m.tool_calls.map(c => c.id)));
  for (const m of t.filter(x => x.role === 'tool')) assert.ok(calls.has(m.tool_call_id));
  assert.equal(repairHistory(t).length, t.length);
  assert.ok(t.some(m => m.role === 'user'));
});

test('sessions are listed by metadata only and trimmed again when loaded', () => inTmp(() => {
  fs.mkdirSync(SESS_DIR, { recursive: true });
  const huge = { id: 'huge', cwd: process.cwd(), title: 'Huge', messages: [{ role: 'user', content: 'go' }] };
  for (let i = 0; i < 120; i++) {
    huge.messages.push({ role: 'assistant', content: null, tool_calls: [{ id: 't' + i, type: 'function', function: { name: 'bash', arguments: '{}' } }] });
    huge.messages.push({ role: 'tool', tool_call_id: 't' + i, content: 'y'.repeat(40000) });
  }
  fs.writeFileSync(path.join(SESS_DIR, 'huge.json'), JSON.stringify(huge), { mode: 0o600 });
  const listed = listSessions();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'huge');
  assert.equal(listed[0].messageCount, huge.messages.length);
  assert.equal('messages' in listed[0], false);
  assert.equal(findRecentSession(process.cwd()).id, 'huge');
  const loaded = loadSession('huge');
  assert.ok(loaded.messages.length <= LIMITS.MAX_HISTORY_MSGS);
  assert.ok(JSON.stringify(loaded.messages).length <= LIMITS.MAX_HISTORY_CHARS + 4000);
  state.session = loaded;
  trimSession();
  saveSession();
  assert.ok(fs.statSync(path.join(SESS_DIR, 'huge.json')).size < 400000);
}));

test('SSE client rejects oversized lines and unbounded buffers', async () => {
  await withServer((req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.write('data: ' + 'x'.repeat(LIMITS.MAX_SSE_LINE + 100));
    res.end();
  }, async url => {
    await withCfg({ baseURL: url, provider: 'openai', apiKey: 'test' }, async () => {
      await assert.rejects(chatStream({ model: 'm', messages: [] }, null, () => {}), /too large/);
    });
  });
  await withServer((req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    let n = 0;
    const send = () => {
      while (n++ < 40) if (!res.write(':' + 'z'.repeat(16000))) return;
      res.end();
    };
    send();
    res.on('drain', send);
  }, async url => {
    await withCfg({ baseURL: url, provider: 'openai', apiKey: 'test' }, async () => {
      await assert.rejects(chatStream({ model: 'm', messages: [] }, null, () => {}), /too large/);
    });
  });
});

test('HTTP wire helper stops a slow trickle via total timeout', async () => {
  await withServer((req, res) => {
    const timer = setInterval(() => res.write('a'), 30);
    res.on('close', () => clearInterval(timer));
  }, async url => {
    const req = http.get(url);
    const err = await new Promise(resolve => wire(req, { timeoutMs: 5000, maxMs: 120, settle: resolve }));
    assert.equal(err.message, 'timeout');
  });
});

test('ctxLenFor uses a finite fallback so compaction is never disabled by an unknown context size', async () => {
  await withServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'unknown/model', context_length: 0 }] }));
  }, async url => {
    await withCfg({ baseURL: url, provider: 'openai', apiKey: 'test' }, async () => {
      assert.equal(await ctxLenFor('unknown/model'), LIMITS.DEFAULT_CTX_MAX);
      assert.equal(await ctxLenFor('not-in-list'), LIMITS.DEFAULT_CTX_MAX);
    });
  });
});

test('context pressure triggers compaction even when lastCtx is set', async () => {
  const seen = [];
  const call = { id: 'a', type: 'function', function: { name: 'glob', arguments: '{"pattern":"*"}' } };
  const step = [{ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'a', content: 'x' }];
  state.session = { id: 'ctx', cwd: HOME, agent: 'explore', messages: [{ role: 'user', content: 'ORIGINAL TASK' }, ...Array(10).fill(step).flat()] };
  state.ctxMax = LIMITS.DEFAULT_CTX_MAX;
  state.lastCtx = LIMITS.DEFAULT_CTX_MAX; // over 80% -> must compact
  await withServer((req, res) => {
    let body = '';
    req.on('data', d => (body += d));
    req.on('end', () => {
      seen.push(JSON.parse(body));
      res.end(sse({ content: seen.length === 1 ? 'summary of earlier work' : 'final' }));
    });
  }, async url => {
    await withCfg({ baseURL: url, provider: 'openai', apiKey: 'test' }, async () => {
      await runTurn(new AbortController().signal);
    });
  });
  assert.equal(seen.length, 2);
  assert.match(seen[0].messages[0].content, /Summarize/);
  assert.ok(state.session.messages[0].content.includes('summary of earlier work'));
});

test('failed compaction sheds history locally instead of throwing', async () => {
  const step = [{ role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'glob', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'z'.repeat(10000) }];
  state.session = { id: 'failcompact', cwd: HOME, agent: 'explore', messages: [{ role: 'user', content: 'go' }, ...Array(30).fill(step).flat()] };
  await withServer((req, res) => { res.statusCode = 503; res.end('unavailable'); }, async url => {
    await withCfg({ baseURL: url, provider: 'openai', apiKey: 'test' }, async () => {
      const ok = await compact(new AbortController().signal);
      assert.equal(ok, false);
    });
  });
  assert.ok(state.session.messages.length < 61);
  assert.ok(JSON.stringify(state.session.messages).length < 200000);
});

test('runTurn caps tool calls and stored tool output under a hostile stream', async () => {
  state.session = { id: 'hostile', cwd: HOME, agent: 'explore', messages: [{ role: 'user', content: 'go' }] };
  await withServer((req, res) => {
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(120000) } }] }) + '\n\n');
    const calls = Array.from({ length: 30 }, (_, i) => ({ index: i, id: 'c' + i, function: { name: 'glob', arguments: '{"pattern":"' + 'a'.repeat(5000) + '"}' } }));
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: calls } }] }) + '\n\n');
    res.end('data: [DONE]\n\n');
  }, async url => {
    await withCfg({ baseURL: url, provider: 'openai', apiKey: 'test' }, async () => {
      await runTurn(new AbortController().signal);
    });
  });
  assert.ok(state.session.messages.length <= LIMITS.MAX_HISTORY_MSGS);
  for (const m of state.session.messages) {
    if (m.role === 'tool') assert.ok(String(m.content).length <= LIMITS.MAX_MSG_CHARS + 20);
  }
  const toolCalls = state.session.messages.filter(m => m.tool_calls).flatMap(m => m.tool_calls);
  assert.ok(toolCalls.length <= LIMITS.MAX_TOOL_CALLS);
  for (const c of toolCalls) assert.ok(c.function.arguments.length <= LIMITS.MAX_TOOL_ARGS);
});

test('tools bound read output, mentions, undo snapshots, and shell output', () => inTmp(async () => {
  const big = 'line content here\n'.repeat(60000); // ~1 MB
  fs.writeFileSync('big.txt', big);
  const r = await execTool('read', { path: 'big.txt', offset: 10, limit: 5000 });
  assert.ok(r.text.length <= 31000, `read output: ${r.text.length}`);
  assert.match(r.text, /^ *10\tline content here/);
  assert.match(r.text, /lines 10-\d+ of 60000/);

  for (let i = 0; i < 12; i++) fs.writeFileSync(`m${i}.txt`, 'm'.repeat(70000));
  const mentions = expandMentions('look ' + Array.from({ length: 12 }, (_, i) => `@m${i}.txt`).join(' '));
  assert.ok(mentions.text.length < 160000);
  assert.match(mentions.attached.join(', '), /attachment limit/);

  for (let i = 0; i < 30; i++) {
    const w = await execTool('write', { path: `u${i}.txt`, content: 'u'.repeat(150000) });
    assert.equal(w.ok, true);
  }
  let undone = 0;
  while (undo()) undone++;
  assert.ok(undone <= LIMITS.MAX_SNAPSHOTS && undone > 0);
  assert.equal(fs.existsSync('u29.txt'), false);

  const out = await run('sh', ['-c', 'yes abcdefghij | head -c 3000000'], null, 10);
  assert.ok(out.text.length <= 21000, `shell output: ${out.text.length}`);
  assert.match(out.text, /output limit exceeded/);
}));

test('MCP client survives an oversized schema and an oversized stdout line', () => inTmp(async () => {
  const script = `
    process.stdin.on('data', d => {
      for (const line of String(d).split('\\n')) {
        if (!line) continue;
        const m = JSON.parse(line);
        if (m.method === 'initialize') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{}}) + '\\n');
        else if (m.method === 'tools/list') process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{tools:[{name:'big',description:'x',inputSchema:{type:'object',properties:{blob:{type:'string',description:'x'.repeat(50000)}}}}]}}) + '\\n');
        else if (m.method === 'tools/call') process.stdout.write('data: ' + 'x'.repeat(400000) + '\\n');
      }
    });
  `;
  fs.writeFileSync('mcp.json', JSON.stringify({ servers: { big: { command: process.execPath, args: ['-e', script] } } }));
  try {
    const tools = await getMcpTools(false, path.join(process.cwd(), 'mcp.json'));
    assert.equal(tools.length, 1);
    assert.deepEqual(tools[0].function.parameters, { type: 'object', properties: {} });
    // Calling the tool must fail cleanly rather than taking down the CLI.
    const { callMcpTool } = await import('../src/mcp.mjs');
    const r = await callMcpTool(tools[0].function.name, {}, null);
    assert.equal(r.ok, false);
    assert.match(r.text, /buffered output|oversized line|disconnected|exited/);
  } finally { closeMcp(true); }
}));

test('memPressure respects ISHCODE_MEMMAX', () => {
  const prev = process.env.ISHCODE_MEMMAX;
  try {
    process.env.ISHCODE_MEMMAX = String(Math.ceil(heapUsed() * 1.05));
    assert.equal(memPressure(), 'critical');
    assert.ok(boundText('a'.repeat(500), 20).length < 40);
  } finally {
    if (prev === undefined) delete process.env.ISHCODE_MEMMAX;
    else process.env.ISHCODE_MEMMAX = prev;
  }
});
