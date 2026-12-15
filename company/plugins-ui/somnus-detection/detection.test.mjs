import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { explicitCsvAttachments, createDetectionBridge, apply, PREFIX } from './index.js';

const payload = Buffer.from('time,flow\n' + '0,1\n'.repeat(512));
const ref = { attachmentId: 'sha256:' + createHash('sha256').update(payload).digest('hex'), name: 'night.CSV', bytes: payload.length };
const names = ['start_detection', 'get_detection_status', 'get_detection_result', 'get_event_evidence'];
const user = (attachment = ref, kind = 'user', type = 'user/message') => ({ type, data: { source: { kind }, content: [{ type: 'file', attachment }] } });
const session = (id = 'session-a', events = [user()], inherited = 0) => ({ id, inheritedEventCount: inherited, snapshotEvents(from) { return events.map((event, seq) => ({ ...event, seq })).slice(from); } });
function fixture({ outcome = 'allowed-once', actor = session(), onApproval } = {}) {
  const calls = [], approvals = [], streamReads = [];
  const controller = new AbortController();
  const ctx = { get(name) { return name === 'approval' ? { async request(request) { approvals.push(request); onApproval?.(controller); return outcome; } } : undefined; },
    attachments: { async *readFileStream(file, signal) { streamReads.push({ file, signal }); for (let i = 0; i < payload.length; i += 127) { signal.throwIfAborted(); yield payload.subarray(i, i + 127); } } } };
  const fetcher = async (url, options) => {
    if (url.endsWith('/resources')) {
      const digest = createHash('sha256'); let bytes = 0;
      for await (const chunk of options.body) { digest.update(chunk); bytes += chunk.length; }
      assert.equal(digest.digest('hex'), ref.attachmentId.slice(7)); assert.equal(bytes, ref.bytes);
      calls.push({ method: 'upload', headers: options.headers });
      return Response.json({ resource_id: ref.attachmentId, bytes, authorized: true });
    }
    const body = JSON.parse(options.body); calls.push({ ...body, headers: options.headers });
    const result = body.method === 'tools/list' ? { tools: names.map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {}, additionalProperties: false } })) }
      : body.method === 'initialize' ? { protocolVersion: '2025-11-25' }
      : { content: [{ type: 'text', text: JSON.stringify({ status: 'running', job_token: 'job_' + 'a'.repeat(64) }) }], isError: false };
    return Response.json({ jsonrpc: '2.0', id: body.id, result });
  };
  const bridge = createDetectionBridge(ctx, { endpoint: 'http://127.0.0.1:12345/api/assistant/dsh-next-runtime/lease/detection', token: 'a'.repeat(64), fetcher });
  return { bridge, ctx, calls, approvals, streamReads, fetcher, exec: { agent: { session: actor }, signal: controller.signal, callId: 'call-1' } };
}

test('only explicitly uploaded CSV from own user events grants a resource', () => {
  const inherited = user({ ...ref, attachmentId: 'sha256:' + 'b'.repeat(64) });
  const own = user();
  const actor = session('session-a', [inherited, user(ref, 'plugin'), user(ref, 'user', 'tool/result'), user(ref, 'user', 'assistant/message'), own], 1);
  assert.deepEqual(explicitCsvAttachments(actor), [ref]);
  assert.deepEqual(explicitCsvAttachments(session('session-a', [inherited], 1)), []);
  assert.deepEqual(explicitCsvAttachments(session('session-a', [user({ ...ref, bytes: 257 * 1024 * 1024 })])), []);
});

test('trusted execution scope, exact approval and streaming bytes reach the real MCP wire contract', async () => {
  const f = fixture(); await f.bridge.execute('start_detection', { resource_id: ref.attachmentId }, f.exec);
  assert.equal(f.approvals.length, 1); assert.equal(f.approvals[0].agent, f.exec.agent);
  assert.equal(f.approvals[0].callId, 'call-1'); assert.equal(f.approvals[0].signal, f.exec.signal);
  assert.equal(f.streamReads.length, 1);
  const call = f.calls.find(call => call.method === 'tools/call');
  assert.equal(call.params.name, 'start_detection'); assert.deepEqual(call.params.arguments, { resource_id: ref.attachmentId });
  assert.equal(call.headers['X-Somnus-Detection-Scope'], 'session-a');
  assert.equal(call.headers['X-Somnus-Detection-Approved'], 'allowed-once');
  assert.ok(!JSON.stringify(call.params).includes('session-a'));
  await f.bridge.execute('start_detection', { resource_id: ref.attachmentId }, f.exec);
  assert.equal(f.streamReads.length, 1);
});

test('ungranted files, paths and forged scope arguments fail before approval or network', async () => {
  for (const args of [{ resource_id: 'C:/private/night.csv' }, { resource_id: ref.attachmentId, session_id: 'session-b' }]) {
    const f = fixture(); await assert.rejects(f.bridge.execute('start_detection', args, f.exec));
    assert.equal(f.calls.length, 0); assert.equal(f.approvals.length, 0);
  }
  const f = fixture({ actor: session('session-a', [user(ref, 'tool')]) });
  await assert.rejects(f.bridge.execute('start_detection', { resource_id: ref.attachmentId }, f.exec));
  assert.equal(f.calls.length, 0);
});

test('denied or cancelled approval cannot upload or start a job', async () => {
  for (const options of [{ outcome: 'rejected' }, { outcome: 'cancelled' }, { onApproval(controller) { controller.abort(); } }]) {
    const f = fixture(options);
    await assert.rejects(f.bridge.execute('start_detection', { resource_id: ref.attachmentId, mode: 'deep' }, f.exec));
    assert.equal(f.calls.length, 0); assert.equal(f.streamReads.length, 0);
  }
});

test('apply registers all four discovered MCP tools and required operational context, not a replaceable system section', async () => {
  const f = fixture(); const registered = [], contexts = [];
  const previous = { endpoint: process.env.DSH_SOMNUS_DETECTION_ENDPOINT, token: process.env.DSH_SOMNUS_DETECTION_TOKEN, fetch: globalThis.fetch };
  process.env.DSH_SOMNUS_DETECTION_ENDPOINT = 'http://127.0.0.1:12345/api/assistant/dsh-next-runtime/lease/detection';
  process.env.DSH_SOMNUS_DETECTION_TOKEN = 'a'.repeat(64); globalThis.fetch = f.fetcher;
  try {
    await apply({ ...f.ctx, tools: { register(definition) { registered.push(definition); } }, effect(setup) { setup(); }, systemPrompt: { context(value) { contexts.push(value); } } });
  } finally {
    globalThis.fetch = previous.fetch;
    if (previous.endpoint === undefined) delete process.env.DSH_SOMNUS_DETECTION_ENDPOINT; else process.env.DSH_SOMNUS_DETECTION_ENDPOINT = previous.endpoint;
    if (previous.token === undefined) delete process.env.DSH_SOMNUS_DETECTION_TOKEN; else process.env.DSH_SOMNUS_DETECTION_TOKEN = previous.token;
  }
  assert.deepEqual(registered.map(tool => tool.name), names.map(name => PREFIX + name));
  assert.equal(contexts[0].required, true); assert.equal(contexts[0].interpolate, false);
  const hint = contexts[0].text({ agent: f.exec.agent }); assert.ok(hint.includes(ref.attachmentId)); assert.ok(hint.includes(ref.name));
  assert.ok(!hint.includes(payload.toString()));
});

