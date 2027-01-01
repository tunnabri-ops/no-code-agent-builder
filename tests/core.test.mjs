import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  NODE_TYPES, TEMPLATES, createNode, createWorkflow, addEdge, validateWorkflow,
  topoSort, renderTemplate, evaluateCondition, applyTransform, pickJsonPath,
  executeWorkflow, serializeWorkflow, parseWorkflow, generateNodeCode,
} from '../src/core.js';

function chainWorkflow() {
  const wf = createWorkflow('Test agent');
  wf.nodes.push(
    createNode('input', 0, 0, { id: 'in1', name: 'Input' }),
    createNode('prompt', 0, 0, { id: 'p1', name: 'Prompt', config: { template: 'Hello {{input}}' } }),
    createNode('output', 0, 0, { id: 'out1', name: 'Output' }),
  );
  addEdge(wf, 'in1', 'p1');
  addEdge(wf, 'p1', 'out1');
  return wf;
}

test('createNode applies defaults and rejects unknown types', () => {
  const node = createNode('llm', 10, 20);
  assert.equal(node.config.temperature, 0.7);
  assert.equal(node.x, 10);
  assert.throws(() => createNode('nope'), /Unknown node type/);
  assert.equal(Object.keys(NODE_TYPES).length, 9);
});

test('validation catches missing input and output', () => {
  const wf = createWorkflow();
  wf.nodes.push(createNode('prompt', 0, 0, { id: 'p1' }));
  const result = validateWorkflow(wf);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('Input')));
  assert.ok(result.errors.some((e) => e.includes('Output')));
});

test('validation catches cycles', () => {
  const wf = chainWorkflow();
  wf.edges.push({ id: 'back', from: 'out1', to: 'in1', when: null });
  const result = validateWorkflow(wf);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('cycle')));
});

test('validation warns about disconnected nodes', () => {
  const wf = chainWorkflow();
  wf.nodes.push(createNode('memory', 0, 0, { id: 'm1', name: 'Lonely note' }));
  const result = validateWorkflow(wf);
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some((w) => w.includes('Lonely note')));
});

test('topoSort orders dependencies first', () => {
  const order = topoSort(chainWorkflow());
  assert.deepEqual(order, ['in1', 'p1', 'out1']);
});

test('addEdge rejects self loops and duplicates', () => {
  const wf = chainWorkflow();
  assert.throws(() => addEdge(wf, 'in1', 'in1'), /itself/);
  assert.throws(() => addEdge(wf, 'in1', 'p1'), /already exists/);
});

test('renderTemplate fills input, node and var placeholders', () => {
  const out = renderTemplate('Hi {{input}}, earlier: {{nodes.p1}}, city {{vars.city}}, keep {{unknown}}', {
    input: 'Rahim', nodes: { p1: 'draft' }, vars: { city: 'Dhaka' },
  });
  assert.equal(out, 'Hi Rahim, earlier: draft, city Dhaka, keep {{unknown}}');
});

test('evaluateCondition covers text and numeric operators', () => {
  assert.equal(evaluateCondition({ operator: 'contains', value: 'BUY' }, 'I want to buy'), true);
  assert.equal(evaluateCondition({ operator: 'greater_than', value: '10' }, '25'), true);
  assert.equal(evaluateCondition({ operator: 'less_or_equal', value: '10' }, '10'), true);
  assert.equal(evaluateCondition({ operator: 'is_empty', value: '' }, '  '), true);
  assert.equal(evaluateCondition({ operator: 'matches', value: '^\\d+$' }, '123'), true);
  assert.throws(() => evaluateCondition({ operator: 'matches', value: '(' }, 'x'), /regular expression/);
});

test('applyTransform handles template, case, replace and json pick', () => {
  assert.equal(applyTransform({ operation: 'uppercase' }, 'abc'), 'ABC');
  assert.equal(applyTransform({ operation: 'replace', find: 'cat', replace: 'dog' }, 'cat cat'), 'dog dog');
  assert.equal(applyTransform({ operation: 'json_pick', jsonPath: 'items.1.name' }, '{"items":[{"name":"a"},{"name":"b"}]}'), 'b');
  assert.equal(applyTransform({ operation: 'template', template: '[{{input}}]' }, 'x'), '[x]');
  assert.throws(() => applyTransform({ operation: 'json_pick', jsonPath: 'a' }, 'not json'), /expected JSON/);
});

test('pickJsonPath walks objects and arrays', () => {
  assert.equal(pickJsonPath({ a: { b: [10, 20] } }, 'a.b.1'), '20');
  assert.equal(pickJsonPath({ a: 1 }, 'missing.deep'), '');
});

test('executeWorkflow runs a prompt chain end to end', async () => {
  const result = await executeWorkflow(chainWorkflow(), { input: 'world' });
  assert.equal(result.output, 'Hello world');
  assert.equal(result.results.p1.status, 'done');
});

test('executeWorkflow branches on condition true and false', async () => {
  const wf = TEMPLATES.find((t) => t.id === 'lead-qualifier').workflow();
  const hot = await executeWorkflow(wf, { input: 'I want to buy now' });
  assert.match(hot.output, /HOT LEAD/);
  assert.equal(hot.results.nurtureReply.status, 'skipped');
  const cold = await executeWorkflow(wf, { input: 'Just looking around' });
  assert.match(cold.output, /NURTURE/);
  assert.equal(cold.results.hotReply.status, 'skipped');
});

test('executeWorkflow calls the LLM with the user key and model', async () => {
  const wf = TEMPLATES[0].workflow();
  let seen;
  const fetchFn = async (url, init) => {
    seen = { url, init };
    return {
      ok: true,
      text: async () => JSON.stringify({ choices: [{ message: { content: 'Sorry about that. Replacement sent.' } }] }),
    };
  };
  const result = await executeWorkflow(wf, {
    input: 'Damaged item',
    llm: { endpoint: 'https://provider.test/v1/chat/completions', model: 'test-model', key: 'sk-test' },
    fetchFn,
  });
  assert.match(result.output, /Replacement sent/);
  assert.equal(seen.init.headers.Authorization, 'Bearer sk-test');
  assert.equal(JSON.parse(seen.init.body).model, 'test-model');
});

test('executeWorkflow refuses to run an LLM node without a key', async () => {
  const wf = TEMPLATES[0].workflow();
  await assert.rejects(
    executeWorkflow(wf, { input: 'hi', llm: { model: 'm', key: '' }, fetchFn: async () => ({}) }),
    /API key/,
  );
});

test('executeWorkflow runs HTTP nodes and renders the URL template', async () => {
  const wf = createWorkflow();
  wf.nodes.push(
    createNode('input', 0, 0, { id: 'in1' }),
    createNode('http', 0, 0, { id: 'h1', config: { method: 'GET', url: 'https://api.test/search?q={{input}}', headers: '{}', body: '' } }),
    createNode('transform', 0, 0, { id: 't1', config: { operation: 'json_pick', jsonPath: 'total' } }),
    createNode('output', 0, 0, { id: 'out1' }),
  );
  addEdge(wf, 'in1', 'h1'); addEdge(wf, 'h1', 't1'); addEdge(wf, 't1', 'out1');
  let requestedUrl;
  const fetchFn = async (url) => {
    requestedUrl = url;
    return { ok: true, text: async () => '{"total": 42}' };
  };
  const result = await executeWorkflow(wf, { input: 'weather', fetchFn });
  assert.equal(requestedUrl, 'https://api.test/search?q=weather');
  assert.equal(result.output, '42');
});

test('executeWorkflow reports HTTP errors honestly', async () => {
  const wf = createWorkflow();
  wf.nodes.push(
    createNode('input', 0, 0, { id: 'in1' }),
    createNode('http', 0, 0, { id: 'h1', name: 'Fetch', config: { method: 'GET', url: 'https://api.test/x', headers: '{}', body: '' } }),
    createNode('output', 0, 0, { id: 'out1' }),
  );
  addEdge(wf, 'in1', 'h1'); addEdge(wf, 'h1', 'out1');
  const fetchFn = async () => ({ ok: false, status: 503, text: async () => 'down' });
  await assert.rejects(executeWorkflow(wf, { input: 'x', fetchFn }), /Fetch: HTTP 503/);
});

test('delay node waits through the injected delay function', async () => {
  const wf = createWorkflow();
  wf.nodes.push(
    createNode('input', 0, 0, { id: 'in1' }),
    createNode('delay', 0, 0, { id: 'd1', config: { ms: 250 } }),
    createNode('output', 0, 0, { id: 'out1' }),
  );
  addEdge(wf, 'in1', 'd1'); addEdge(wf, 'd1', 'out1');
  let waited = 0;
  const result = await executeWorkflow(wf, { input: 'later', delayFn: async (ms) => { waited = ms; } });
  assert.equal(waited, 250);
  assert.equal(result.output, 'later');
});

test('all four templates are valid workflows', () => {
  assert.equal(TEMPLATES.length, 4);
  for (const template of TEMPLATES) {
    const result = validateWorkflow(template.workflow());
    assert.equal(result.ok, true, `${template.id}: ${result.errors.join(' ')}`);
  }
});

test('serialize and parse round-trip without leaking secrets', () => {
  const wf = chainWorkflow();
  wf.nodes[1].config.apiKey = 'sk-secret';
  const json = serializeWorkflow(wf);
  assert.ok(!json.includes('sk-secret'));
  const parsed = parseWorkflow(json);
  assert.equal(parsed.nodes.length, 3);
  assert.equal(parsed.edges.length, 2);
  assert.equal(parsed.name, 'Test agent');
});

test('parseWorkflow rejects bad input', () => {
  assert.throws(() => parseWorkflow('not json'), /not valid JSON/);
  assert.throws(() => parseWorkflow('{"nodes":[]}'), /nodes.*edges/);
  assert.throws(() => parseWorkflow({ nodes: [{ id: 'x', type: 'alien' }], edges: [] }), /unknown type/);
});

test('parseWorkflow drops edges to missing nodes and strips keys', () => {
  const parsed = parseWorkflow({
    name: 'Imported',
    nodes: [
      { id: 'a', type: 'input', config: { api_key: 'sk-x' } },
      { id: 'b', type: 'output' },
    ],
    edges: [
      { from: 'a', to: 'b' },
      { from: 'a', to: 'ghost' },
    ],
  });
  assert.equal(parsed.edges.length, 1);
  assert.ok(!JSON.stringify(parsed).includes('sk-x'));
});

test('generateNodeCode produces runnable standalone code', () => {
  const code = generateNodeCode(TEMPLATES.find((t) => t.id === 'lead-qualifier').workflow());
  assert.match(code, /HOT LEAD/);
  assert.match(code, /process\.env\.LLM_API_KEY/);
  assert.ok(!code.includes('sk-'));
  const dir = mkdtempSync(join(tmpdir(), 'ncab-'));
  const file = join(dir, 'agent.mjs');
  writeFileSync(file, code);
  const out = execFileSync(process.execPath, [file, 'I want to buy 10 units'], { encoding: 'utf8' });
  assert.match(out, /HOT LEAD/);
  const cold = execFileSync(process.execPath, [file, 'hello there'], { encoding: 'utf8' });
  assert.match(cold, /NURTURE/);
});

test('generateNodeCode includes every node and no eval', () => {
  const code = generateNodeCode(chainWorkflow());
  assert.match(code, /Hello \{\{input\}\}/);
  assert.ok(!/\beval\s*\(/.test(code));
  assert.throws(() => generateNodeCode(createWorkflow()), /at least one node/);
});

test('generated code matches browser numeric condition semantics', () => {
  const wf = createWorkflow('Numeric branch');
  wf.nodes.push(
    createNode('input', 0, 0, { id: 'in1', name: 'Input' }),
    createNode('condition', 0, 0, { id: 'c1', name: 'Equals ten', config: { operator: 'equals', value: '10' } }),
    createNode('prompt', 0, 0, { id: 'yes', name: 'Yes', config: { template: 'TEN' } }),
    createNode('prompt', 0, 0, { id: 'no', name: 'No', config: { template: 'NOT TEN' } }),
    createNode('output', 0, 0, { id: 'out1', name: 'Output' }),
  );
  wf.edges.push(
    { id: 'e1', from: 'in1', to: 'c1', when: null },
    { id: 'e2', from: 'c1', to: 'yes', when: 'true' },
    { id: 'e3', from: 'c1', to: 'no', when: 'false' },
    { id: 'e4', from: 'yes', to: 'out1', when: null },
    { id: 'e5', from: 'no', to: 'out1', when: null },
  );
  const dir = mkdtempSync(join(tmpdir(), 'ncab-'));
  const file = join(dir, 'agent.mjs');
  writeFileSync(file, generateNodeCode(wf));
  // "10.0" equals 10 numerically, exactly as evaluateCondition treats it.
  assert.equal(evaluateCondition({ operator: 'equals', value: '10' }, '10.0'), true);
  assert.match(execFileSync(process.execPath, [file, '10.0'], { encoding: 'utf8' }), /^TEN$/m);
  assert.match(execFileSync(process.execPath, [file, '11'], { encoding: 'utf8' }), /NOT TEN/);
});

test('validation warns about nodes unreachable from the input', () => {
  const wf = chainWorkflow();
  wf.nodes.push(
    createNode('prompt', 0, 0, { id: 'p2', name: 'Side prompt' }),
    createNode('output', 0, 0, { id: 'out2', name: 'Side output' }),
  );
  addEdge(wf, 'p2', 'out2');
  const result = validateWorkflow(wf);
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some((w) => w.includes('Side prompt') && w.includes('skipped')));
  assert.ok(result.warnings.some((w) => w.includes('Side output')));
  assert.ok(!result.warnings.some((w) => w.includes('"Prompt"')));
});

test('validation warns when a condition branch goes nowhere', () => {
  const wf = createWorkflow('Branch');
  wf.nodes.push(
    createNode('input', 0, 0, { id: 'in1', name: 'Input' }),
    createNode('condition', 0, 0, { id: 'c1', name: 'Wants to buy?', config: { operator: 'contains', value: 'buy' } }),
    createNode('output', 0, 0, { id: 'out1', name: 'Output' }),
  );
  wf.edges.push(
    { id: 'e1', from: 'in1', to: 'c1', when: null },
    { id: 'e2', from: 'c1', to: 'out1', when: 'true' },
  );
  const result = validateWorkflow(wf);
  assert.equal(result.ok, true);
  assert.ok(result.warnings.some((w) => w.includes('Wants to buy?') && w.includes('"false"')));
});

test('slugify and word_count transforms', () => {
  assert.equal(applyTransform({ operation: 'slugify' }, 'Hello, World! 2027'), 'hello-world-2027');
  assert.equal(applyTransform({ operation: 'slugify' }, '  --Already--Slugged--  '), 'already-slugged');
  assert.equal(applyTransform({ operation: 'slugify' }, '!!!'), '');
  assert.equal(applyTransform({ operation: 'word_count' }, 'one two  three\nfour'), '4');
  assert.equal(applyTransform({ operation: 'word_count' }, '   '), '0');
});

test('generated code supports slugify and word_count', () => {
  const wf = createWorkflow('Slug');
  wf.nodes.push(
    createNode('input', 0, 0, { id: 'in1', name: 'Input' }),
    createNode('transform', 0, 0, { id: 't1', name: 'Slug', config: { operation: 'slugify' } }),
    createNode('output', 0, 0, { id: 'out1', name: 'Output' }),
  );
  addEdge(wf, 'in1', 't1'); addEdge(wf, 't1', 'out1');
  const dir = mkdtempSync(join(tmpdir(), 'ncab-'));
  const file = join(dir, 'agent.mjs');
  writeFileSync(file, generateNodeCode(wf));
  assert.match(execFileSync(process.execPath, [file, 'My First Post!'], { encoding: 'utf8' }), /^my-first-post$/m);
});
