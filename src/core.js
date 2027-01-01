// Core workflow logic for No-code Agent Builder.
// Pure and dependency-free so the same code runs in the browser and in tests.

export const NODE_TYPES = {
  input:     { label: 'Input',        color: '#2563eb', defaults: { defaultValue: '' } },
  prompt:    { label: 'Prompt',       color: '#7c3aed', defaults: { template: '{{input}}' } },
  llm:       { label: 'LLM',          color: '#db2777', defaults: { system: 'You are a helpful assistant.', prompt: '{{input}}', temperature: 0.7 } },
  http:      { label: 'HTTP Request', color: '#0891b2', defaults: { method: 'GET', url: 'https://api.example.com/data?q={{input}}', headers: '{}', body: '' } },
  condition: { label: 'Condition',    color: '#d97706', defaults: { operator: 'contains', value: '' } },
  transform: { label: 'Transform',    color: '#059669', defaults: { operation: 'template', template: '{{input}}', find: '', replace: '', jsonPath: '' } },
  memory:    { label: 'Memory Note',  color: '#65a30d', defaults: { text: 'Context: ' } },
  delay:     { label: 'Delay',        color: '#64748b', defaults: { ms: 500 } },
  output:    { label: 'Output',       color: '#0f766e', defaults: { format: 'text' } },
};

let counter = 0;
export function makeId(prefix = 'n') {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter}`;
}

export function createNode(type, x = 80, y = 80, overrides = {}) {
  const meta = NODE_TYPES[type];
  if (!meta) throw new Error(`Unknown node type: ${type}`);
  return {
    id: overrides.id || makeId(),
    type,
    name: overrides.name || meta.label,
    x, y,
    config: { ...meta.defaults, ...(overrides.config || {}) },
  };
}

export function createWorkflow(name = 'Untitled agent') {
  return { version: 1, name, nodes: [], edges: [] };
}

export function addEdge(workflow, from, to, when = null) {
  if (from === to) throw new Error('A node cannot connect to itself.');
  if (workflow.edges.some((e) => e.from === from && e.to === to && (e.when || null) === when)) {
    throw new Error('That connection already exists.');
  }
  const edge = { id: makeId('e'), from, to, when };
  workflow.edges.push(edge);
  return edge;
}

// ---------- Validation ----------

export function validateWorkflow(workflow) {
  const errors = [];
  const warnings = [];
  if (!workflow || typeof workflow !== 'object') return { ok: false, errors: ['Workflow is not an object.'], warnings };
  const nodes = Array.isArray(workflow.nodes) ? workflow.nodes : [];
  const edges = Array.isArray(workflow.edges) ? workflow.edges : [];
  if (!nodes.length) errors.push('Add at least one node.');
  const ids = new Set();
  for (const node of nodes) {
    if (!node.id) errors.push('A node is missing its id.');
    if (ids.has(node.id)) errors.push(`Duplicate node id: ${node.id}`);
    ids.add(node.id);
    if (!NODE_TYPES[node.type]) errors.push(`Unknown node type: ${node.type}`);
  }
  for (const edge of edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) errors.push('A connection points to a missing node.');
    if (edge.from === edge.to) errors.push('A node connects to itself.');
    if (edge.when && edge.when !== 'true' && edge.when !== 'false') errors.push(`Invalid branch label: ${edge.when}`);
  }
  if (nodes.length && !nodes.some((n) => n.type === 'input')) errors.push('Add an Input node so the agent has a starting point.');
  if (nodes.length && !nodes.some((n) => n.type === 'output')) errors.push('Add an Output node so the result has somewhere to go.');
  const order = topoSort(workflow);
  if (nodes.length && order.length !== nodes.length) errors.push('The workflow contains a cycle. Remove a connection to break the loop.');
  const connected = new Set();
  edges.forEach((e) => { connected.add(e.from); connected.add(e.to); });
  for (const node of nodes) {
    if (nodes.length > 1 && !connected.has(node.id)) warnings.push(`"${node.name}" is not connected to anything.`);
  }
  // Nodes in a separate component never receive the run input, so they are
  // skipped at run time. Flag them before the user wonders why.
  const outgoing = new Map(nodes.map((n) => [n.id, []]));
  edges.forEach((e) => { if (outgoing.has(e.from)) outgoing.get(e.from).push(e.to); });
  const reachable = new Set();
  const queue = nodes.filter((n) => n.type === 'input').map((n) => n.id);
  while (queue.length) {
    const id = queue.shift();
    if (reachable.has(id)) continue;
    reachable.add(id);
    queue.push(...(outgoing.get(id) || []));
  }
  if (nodes.some((n) => n.type === 'input')) {
    for (const node of nodes) {
      if (connected.has(node.id) && !reachable.has(node.id)) {
        warnings.push(`"${node.name}" cannot be reached from the Input node and will be skipped.`);
      }
    }
  }
  for (const node of nodes) {
    if (node.type !== 'condition') continue;
    const branches = new Set(edges.filter((e) => e.from === node.id).map((e) => e.when));
    if (branches.size && !branches.has(null)) {
      for (const label of ['true', 'false']) {
        if (!branches.has(label)) {
          warnings.push(`"${node.name}" has no "${label}" connection, so that path ends there.`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function topoSort(workflow) {
  const nodes = workflow.nodes || [];
  const edges = workflow.edges || [];
  const indegree = new Map(nodes.map((n) => [n.id, 0]));
  const outgoing = new Map(nodes.map((n) => [n.id, []]));
  for (const edge of edges) {
    if (!indegree.has(edge.from) || !indegree.has(edge.to)) continue;
    indegree.set(edge.to, indegree.get(edge.to) + 1);
    outgoing.get(edge.from).push(edge.to);
  }
  const queue = nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const next of outgoing.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  return order;
}

// ---------- Templates / expressions (no eval anywhere) ----------

export function renderTemplate(template, context = {}) {
  const text = String(template ?? '');
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, path) => {
    if (path === 'input' || path === 'output') return String(context.input ?? '');
    if (path.startsWith('nodes.')) {
      const id = path.slice('nodes.'.length);
      return String(context.nodes?.[id] ?? '');
    }
    if (path.startsWith('vars.')) {
      const key = path.slice('vars.'.length);
      return String(context.vars?.[key] ?? '');
    }
    return match;
  });
}

export function evaluateCondition(config, input) {
  const left = String(input ?? '');
  const right = String(config?.value ?? '');
  const numLeft = Number(left.trim());
  const numRight = Number(right.trim());
  const numeric = left.trim() !== '' && right.trim() !== '' && Number.isFinite(numLeft) && Number.isFinite(numRight);
  switch (config?.operator) {
    case 'equals': return numeric ? numLeft === numRight : left === right;
    case 'not_equals': return numeric ? numLeft !== numRight : left !== right;
    case 'contains': return left.toLowerCase().includes(right.toLowerCase());
    case 'not_contains': return !left.toLowerCase().includes(right.toLowerCase());
    case 'starts_with': return left.startsWith(right);
    case 'ends_with': return left.endsWith(right);
    case 'greater_than': return numeric && numLeft > numRight;
    case 'less_than': return numeric && numLeft < numRight;
    case 'greater_or_equal': return numeric && numLeft >= numRight;
    case 'less_or_equal': return numeric && numLeft <= numRight;
    case 'is_empty': return left.trim() === '';
    case 'not_empty': return left.trim() !== '';
    case 'matches': {
      try { return new RegExp(right).test(left); } catch { throw new Error(`Invalid regular expression: ${right}`); }
    }
    default: throw new Error(`Unknown condition operator: ${config?.operator}`);
  }
}

export function pickJsonPath(value, path) {
  let current = value;
  for (const part of String(path || '').split('.').filter(Boolean)) {
    if (current == null) return '';
    current = Array.isArray(current) && /^\d+$/.test(part) ? current[Number(part)] : current[part];
  }
  if (current == null) return '';
  return typeof current === 'object' ? JSON.stringify(current, null, 2) : String(current);
}

export function applyTransform(config, input, context = {}) {
  const text = String(input ?? '');
  switch (config?.operation) {
    case 'template': return renderTemplate(config.template, { ...context, input: text });
    case 'uppercase': return text.toUpperCase();
    case 'lowercase': return text.toLowerCase();
    case 'trim': return text.trim();
    case 'replace': return config.find ? text.split(String(config.find)).join(String(config.replace ?? '')) : text;
    case 'json_pick': {
      let parsed;
      try { parsed = JSON.parse(text); } catch { throw new Error('Transform expected JSON input but received plain text.'); }
      return pickJsonPath(parsed, config.jsonPath);
    }
    case 'prefix': return `${config.template ?? ''}${text}`;
    case 'suffix': return `${text}${config.template ?? ''}`;
    case 'slugify':
      return text.normalize('NFKD').toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '');
    case 'word_count':
      return String(text.trim() ? text.trim().split(/\s+/).length : 0);
    default: throw new Error(`Unknown transform operation: ${config?.operation}`);
  }
}

// ---------- Execution ----------

const defaultDelay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function executeWorkflow(workflow, options = {}) {
  const validation = validateWorkflow(workflow);
  if (!validation.ok) throw new Error(validation.errors.join(' '));
  const fetchFn = options.fetchFn || globalThis.fetch;
  const delayFn = options.delayFn || defaultDelay;
  const llm = options.llm || {};
  const byId = new Map(workflow.nodes.map((n) => [n.id, n]));
  const incoming = new Map(workflow.nodes.map((n) => [n.id, []]));
  workflow.edges.forEach((e) => incoming.get(e.to)?.push(e));
  const results = {};   // id -> {status, output, error?, branch?}
  const outputs = {};   // id -> output string, for {{nodes.id}}
  const log = [];
  const emit = (entry) => { log.push(entry); options.onNode?.(entry); };

  for (const id of topoSort(workflow)) {
    const node = byId.get(id);
    const edgesIn = incoming.get(id);
    let activeInputs = [];
    if (node.type === 'input') {
      activeInputs = [String(options.input ?? node.config.defaultValue ?? '')];
    } else {
      for (const edge of edgesIn) {
        const source = results[edge.from];
        if (!source || source.status !== 'done') continue;
        if (edge.when && source.branch !== edge.when) continue;
        activeInputs.push(source.output);
      }
      if (!activeInputs.length) {
        results[id] = { status: 'skipped', output: '' };
        emit({ id, name: node.name, status: 'skipped', output: '' });
        continue;
      }
    }
    const input = activeInputs.join('\n\n');
    const context = { input, nodes: outputs, vars: options.vars || {} };
    emit({ id, name: node.name, status: 'running', output: '' });
    try {
      let output = '';
      let branch;
      switch (node.type) {
        case 'input':
          output = input || String(node.config.defaultValue || '');
          break;
        case 'prompt':
          output = renderTemplate(node.config.template, context);
          break;
        case 'memory':
          output = `${renderTemplate(node.config.text, context)}${input}`;
          break;
        case 'transform':
          output = applyTransform(node.config, input, context);
          break;
        case 'condition': {
          const passed = evaluateCondition(node.config, input);
          branch = passed ? 'true' : 'false';
          output = input;
          break;
        }
        case 'delay': {
          const ms = Math.min(Math.max(Number(node.config.ms) || 0, 0), 60000);
          await delayFn(ms);
          output = input;
          break;
        }
        case 'http':
          output = await runHttp(node.config, context, fetchFn);
          break;
        case 'llm':
          output = await runLlm(node.config, context, llm, fetchFn);
          break;
        case 'output':
          output = node.config.format === 'json'
            ? JSON.stringify({ result: input }, null, 2)
            : input;
          break;
        default:
          throw new Error(`Cannot run node type: ${node.type}`);
      }
      results[id] = { status: 'done', output, branch };
      outputs[id] = output;
      emit({ id, name: node.name, status: 'done', output, branch });
    } catch (error) {
      const message = error?.message || String(error);
      results[id] = { status: 'error', output: '', error: message };
      emit({ id, name: node.name, status: 'error', output: '', error: message });
      throw new Error(`${node.name}: ${message}`);
    }
  }

  const outputNodes = workflow.nodes.filter((n) => n.type === 'output' && results[n.id]?.status === 'done');
  const finalOutput = outputNodes.map((n) => results[n.id].output).join('\n\n');
  return { output: finalOutput, results, log, warnings: validation.warnings };
}

async function runHttp(config, context, fetchFn) {
  if (typeof fetchFn !== 'function') throw new Error('Fetch is not available in this environment.');
  const url = renderTemplate(config.url, context).trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('HTTP node needs a full http:// or https:// URL.');
  let headers = {};
  const rawHeaders = renderTemplate(config.headers || '{}', context).trim();
  if (rawHeaders) {
    try { headers = JSON.parse(rawHeaders); } catch { throw new Error('Headers must be valid JSON, for example {"Accept":"application/json"}.'); }
  }
  const method = String(config.method || 'GET').toUpperCase();
  const init = { method, headers };
  if (method !== 'GET' && method !== 'HEAD' && config.body) {
    init.body = renderTemplate(config.body, context);
  }
  let response;
  try {
    response = await fetchFn(url, init);
  } catch (error) {
    throw new Error(`Request failed (${error?.message || error}). In the browser this is often a CORS block by the target site.`);
  }
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
}

async function runLlm(config, context, llm, fetchFn) {
  if (typeof fetchFn !== 'function') throw new Error('Fetch is not available in this environment.');
  const endpoint = String(llm.endpoint || 'https://api.openai.com/v1/chat/completions').trim();
  const model = String(llm.model || '').trim();
  const key = String(llm.key || '').trim();
  if (!model) throw new Error('Set a model name in the LLM settings before running.');
  if (!key) throw new Error('Paste your API key in the LLM settings before running. It stays in this tab only.');
  const prompt = renderTemplate(config.prompt, context);
  let response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: Number(config.temperature ?? 0.7),
        messages: [
          { role: 'system', content: renderTemplate(config.system || '', context) },
          { role: 'user', content: prompt },
        ],
      }),
    });
  } catch (error) {
    throw new Error(`LLM request failed (${error?.message || error}). Check the endpoint, or the provider may block browser CORS.`);
  }
  const text = await response.text();
  if (!response.ok) throw new Error(`LLM HTTP ${response.status}: ${text.slice(0, 300)}`);
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('LLM provider returned non-JSON data.'); }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('LLM response had no choices[0].message.content. Is this an OpenAI-compatible endpoint?');
  return content;
}

// ---------- Import / export ----------

const SECRET_KEYS = new Set(['apikey', 'api_key', 'key', 'token', 'secret', 'password', 'authorization']);

function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEYS.has(k.toLowerCase())) continue;
      clean[k] = stripSecrets(v);
    }
    return clean;
  }
  return value;
}

export function serializeWorkflow(workflow) {
  return JSON.stringify(stripSecrets({
    version: 1,
    name: String(workflow.name || 'Untitled agent'),
    nodes: workflow.nodes,
    edges: workflow.edges,
  }), null, 2);
}

export function parseWorkflow(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw); } catch { throw new Error('That file is not valid JSON.'); }
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
    throw new Error('Workflow JSON must contain "nodes" and "edges" arrays.');
  }
  const nodes = data.nodes.map((node, index) => {
    if (!node || !NODE_TYPES[node.type]) throw new Error(`Node ${index + 1} has an unknown type: ${node?.type}`);
    return {
      id: String(node.id || makeId()),
      type: node.type,
      name: String(node.name || NODE_TYPES[node.type].label).slice(0, 80),
      x: Number.isFinite(Number(node.x)) ? Number(node.x) : 80 + index * 40,
      y: Number.isFinite(Number(node.y)) ? Number(node.y) : 80 + index * 40,
      config: stripSecrets({ ...NODE_TYPES[node.type].defaults, ...(node.config || {}) }),
    };
  });
  const ids = new Set(nodes.map((n) => n.id));
  const edges = data.edges
    .filter((e) => e && ids.has(e.from) && ids.has(e.to) && e.from !== e.to)
    .map((e) => ({
      id: String(e.id || makeId('e')),
      from: e.from,
      to: e.to,
      when: e.when === 'true' || e.when === 'false' ? e.when : null,
    }));
  const workflow = { version: 1, name: String(data.name || 'Imported agent').slice(0, 120), nodes, edges };
  const validation = validateWorkflow(workflow);
  const structural = validation.errors.filter((e) => !e.startsWith('Add an'));
  if (structural.length) throw new Error(structural.join(' '));
  return workflow;
}

// ---------- Code generation ----------

export function generateNodeCode(workflow) {
  const validation = validateWorkflow(workflow);
  if (!validation.ok) throw new Error(validation.errors.join(' '));
  const order = topoSort(workflow);
  const byId = new Map(workflow.nodes.map((n) => [n.id, n]));
  const incoming = new Map(workflow.nodes.map((n) => [n.id, []]));
  workflow.edges.forEach((e) => incoming.get(e.to)?.push(e));
  const varName = (id) => `v_${String(id).replace(/[^a-zA-Z0-9_]/g, '_')}`;
  const lines = [];
  lines.push(`// ${String(workflow.name || 'Agent').replace(/\n/g, ' ')}`);
  lines.push('// Generated by No-code Agent Builder. Run: node agent.mjs "your input"');
  lines.push('// LLM nodes read LLM_API_KEY, LLM_MODEL and LLM_ENDPOINT from the environment.');
  lines.push('');
  lines.push('const render = (template, input, nodes) => String(template ?? "").replace(/\\{\\{\\s*([\\w.]+)\\s*\\}\\}/g, (m, p) =>');
  lines.push('  p === "input" || p === "output" ? String(input ?? "") : p.startsWith("nodes.") ? String(nodes[p.slice(6)] ?? "") : m);');
  lines.push('const nodes = {};');
  lines.push('const branches = {};');
  lines.push('');
  lines.push('async function llm(system, prompt, temperature) {');
  lines.push('  const key = process.env.LLM_API_KEY;');
  lines.push('  const model = process.env.LLM_MODEL;');
  lines.push('  const endpoint = process.env.LLM_ENDPOINT || "https://api.openai.com/v1/chat/completions";');
  lines.push('  if (!key || !model) throw new Error("Set LLM_API_KEY and LLM_MODEL environment variables.");');
  lines.push('  const res = await fetch(endpoint, { method: "POST",');
  lines.push('    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },');
  lines.push('    body: JSON.stringify({ model, temperature, messages: [');
  lines.push('      { role: "system", content: system }, { role: "user", content: prompt }] }) });');
  lines.push('  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);');
  lines.push('  const data = await res.json();');
  lines.push('  return data.choices[0].message.content;');
  lines.push('}');
  lines.push('');
  lines.push('function condition(operator, value, input) {');
  lines.push('  const left = String(input ?? ""), right = String(value ?? "");');
  lines.push('  const a = Number(left.trim()), b = Number(right.trim());');
  lines.push('  const numeric = left.trim() !== "" && right.trim() !== "" && Number.isFinite(a) && Number.isFinite(b);');
  lines.push('  switch (operator) {');
  lines.push('    case "equals": return numeric ? a === b : left === right;');
  lines.push('    case "not_equals": return numeric ? a !== b : left !== right;');
  lines.push('    case "contains": return left.toLowerCase().includes(right.toLowerCase());');
  lines.push('    case "not_contains": return !left.toLowerCase().includes(right.toLowerCase());');
  lines.push('    case "starts_with": return left.startsWith(right);');
  lines.push('    case "ends_with": return left.endsWith(right);');
  lines.push('    case "greater_than": return numeric && a > b;');
  lines.push('    case "less_than": return numeric && a < b;');
  lines.push('    case "greater_or_equal": return numeric && a >= b;');
  lines.push('    case "less_or_equal": return numeric && a <= b;');
  lines.push('    case "is_empty": return left.trim() === "";');
  lines.push('    case "not_empty": return left.trim() !== "";');
  lines.push('    case "matches": return new RegExp(right).test(left);');
  lines.push('    default: throw new Error(`Unknown operator ${operator}`);');
  lines.push('  }');
  lines.push('}');
  lines.push('');
  lines.push('async function main() {');
  lines.push('  const userInput = process.argv.slice(2).join(" ");');
  for (const id of order) {
    const node = byId.get(id);
    const v = varName(id);
    const cfg = JSON.stringify(stripSecrets(node.config));
    lines.push(`  // ${node.name.replace(/\n/g, ' ')} (${node.type})`);
    if (node.type === 'input') {
      lines.push(`  let ${v} = userInput || ${JSON.stringify(String(node.config.defaultValue || ''))};`);
    } else {
      const parts = incoming.get(id).map((edge) => {
        const src = varName(edge.from);
        return edge.when
          ? `(branches[${JSON.stringify(edge.from)}] === ${JSON.stringify(edge.when)} ? ${src} : null)`
          : src;
      });
      lines.push(`  const in_${v} = [${parts.join(', ')}].filter((x) => x !== null && x !== undefined).join("\\n\\n");`);
      lines.push(`  let ${v} = "";`);
      lines.push(`  if ([${parts.join(', ')}].some((x) => x !== null && x !== undefined)) {`);
      switch (node.type) {
        case 'prompt':
          lines.push(`    ${v} = render(${cfg}.template, in_${v}, nodes);`);
          break;
        case 'memory':
          lines.push(`    ${v} = render(${cfg}.text, in_${v}, nodes) + in_${v};`);
          break;
        case 'transform':
          lines.push(`    ${v} = transform(${cfg}, in_${v});`);
          break;
        case 'condition':
          lines.push(`    branches[${JSON.stringify(id)}] = condition(${cfg}.operator, ${cfg}.value, in_${v}) ? "true" : "false";`);
          lines.push(`    ${v} = in_${v};`);
          break;
        case 'delay':
          lines.push(`    await new Promise((r) => setTimeout(r, Math.min(Math.max(Number(${cfg}.ms) || 0, 0), 60000)));`);
          lines.push(`    ${v} = in_${v};`);
          break;
        case 'http':
          lines.push(`    ${v} = await httpNode(${cfg}, in_${v});`);
          break;
        case 'llm':
          lines.push(`    ${v} = await llm(render(${cfg}.system, in_${v}, nodes), render(${cfg}.prompt, in_${v}, nodes), Number(${cfg}.temperature ?? 0.7));`);
          break;
        case 'output':
          lines.push(`    ${v} = ${cfg}.format === "json" ? JSON.stringify({ result: in_${v} }, null, 2) : in_${v};`);
          break;
        default:
          lines.push(`    ${v} = in_${v};`);
      }
      lines.push('  }');
    }
    lines.push(`  nodes[${JSON.stringify(id)}] = ${v};`);
  }
  const outputVars = workflow.nodes.filter((n) => n.type === 'output').map((n) => varName(n.id));
  lines.push(`  console.log([${outputVars.join(', ')}].filter(Boolean).join("\\n\\n"));`);
  lines.push('}');
  lines.push('');
  lines.push('function transform(cfg, input) {');
  lines.push('  const text = String(input ?? "");');
  lines.push('  switch (cfg.operation) {');
  lines.push('    case "template": return render(cfg.template, text, nodes);');
  lines.push('    case "uppercase": return text.toUpperCase();');
  lines.push('    case "lowercase": return text.toLowerCase();');
  lines.push('    case "trim": return text.trim();');
  lines.push('    case "replace": return cfg.find ? text.split(String(cfg.find)).join(String(cfg.replace ?? "")) : text;');
  lines.push('    case "prefix": return `${cfg.template ?? ""}${text}`;');
  lines.push('    case "suffix": return `${text}${cfg.template ?? ""}`;');
  lines.push('    case "slugify": return text.normalize("NFKD").toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");');
  lines.push('    case "word_count": return String(text.trim() ? text.trim().split(/\\s+/).length : 0);');
  lines.push('    case "json_pick": {');
  lines.push('      let cur = JSON.parse(text);');
  lines.push('      for (const part of String(cfg.jsonPath || "").split(".").filter(Boolean)) cur = cur?.[part];');
  lines.push('      return cur == null ? "" : typeof cur === "object" ? JSON.stringify(cur, null, 2) : String(cur);');
  lines.push('    }');
  lines.push('    default: throw new Error(`Unknown transform ${cfg.operation}`);');
  lines.push('  }');
  lines.push('}');
  lines.push('');
  lines.push('async function httpNode(cfg, input) {');
  lines.push('  const url = render(cfg.url, input, nodes).trim();');
  lines.push('  const headers = cfg.headers ? JSON.parse(render(cfg.headers, input, nodes)) : {};');
  lines.push('  const method = String(cfg.method || "GET").toUpperCase();');
  lines.push('  const init = { method, headers };');
  lines.push('  if (method !== "GET" && method !== "HEAD" && cfg.body) init.body = render(cfg.body, input, nodes);');
  lines.push('  const res = await fetch(url, init);');
  lines.push('  const text = await res.text();');
  lines.push('  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);');
  lines.push('  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }');
  lines.push('}');
  lines.push('');
  lines.push('main().catch((error) => { console.error(error.message); process.exit(1); });');
  lines.push('');
  return lines.join('\n');
}

// ---------- Starter templates ----------

function chain(name, specs) {
  const workflow = createWorkflow(name);
  specs.forEach(([type, nodeName, config], index) => {
    workflow.nodes.push(createNode(type, 60 + index * 230, 140 + (index % 2) * 90, {
      id: `${type}${index + 1}`, name: nodeName, config,
    }));
    if (index > 0) {
      workflow.edges.push({ id: `e${index}`, from: workflow.nodes[index - 1].id, to: workflow.nodes[index].id, when: null });
    }
  });
  return workflow;
}

export const TEMPLATES = [
  {
    id: 'support-reply',
    title: 'Support reply assistant',
    description: 'Turn a customer message into a polite, ready-to-send reply.',
    workflow: () => chain('Support reply assistant', [
      ['input', 'Customer message', { defaultValue: 'My order arrived damaged. What can you do?' }],
      ['memory', 'Tone guide', { text: 'Tone: friendly, short, apologetic. Offer a replacement or refund.\n\nCustomer said: ' }],
      ['llm', 'Write reply', { system: 'You write customer support replies. Be warm and concrete.', prompt: '{{input}}', temperature: 0.5 }],
      ['output', 'Reply', { format: 'text' }],
    ]),
  },
  {
    id: 'content-writer',
    title: 'Content writer',
    description: 'Topic in, structured social post out.',
    workflow: () => chain('Content writer', [
      ['input', 'Topic', { defaultValue: 'Why small shops should keep digital records' }],
      ['prompt', 'Brief', { template: 'Write a social media post about: {{input}}\nInclude a hook, 3 short points, and a question at the end. Add 5 hashtags.' }],
      ['llm', 'Draft post', { system: 'You are a social media copywriter.', prompt: '{{input}}', temperature: 0.8 }],
      ['transform', 'Clean up', { operation: 'trim' }],
      ['output', 'Post', { format: 'text' }],
    ]),
  },
  {
    id: 'api-summarizer',
    title: 'API summarizer',
    description: 'Fetch a public JSON API and summarize the result with an LLM.',
    workflow: () => chain('API summarizer', [
      ['input', 'Search word', { defaultValue: 'weather' }],
      ['http', 'Fetch API', { method: 'GET', url: 'https://api.github.com/search/repositories?q={{input}}&per_page=3', headers: '{"Accept":"application/vnd.github+json"}', body: '' }],
      ['prompt', 'Summarize request', { template: 'Summarize these API results in plain language. Name each item and why it matters:\n\n{{input}}' }],
      ['llm', 'Summarize', { system: 'You summarize data clearly and briefly.', prompt: '{{input}}', temperature: 0.3 }],
      ['output', 'Summary', { format: 'text' }],
    ]),
  },
  {
    id: 'lead-qualifier',
    title: 'Lead qualifier',
    description: 'Route a lead message to a hot or nurture reply based on buying intent.',
    workflow: () => {
      const workflow = createWorkflow('Lead qualifier');
      const input = createNode('input', 60, 220, { id: 'leadInput', name: 'Lead message', config: { defaultValue: 'I want to buy 50 units. Please send the price today.' } });
      const check = createNode('condition', 300, 220, { id: 'intentCheck', name: 'Wants to buy?', config: { operator: 'contains', value: 'buy' } });
      const hot = createNode('prompt', 560, 110, { id: 'hotReply', name: 'Hot lead reply', config: { template: 'HOT LEAD\n\nReply fast with price, delivery time and a payment link.\n\nLead said: {{input}}' } });
      const nurture = createNode('prompt', 560, 340, { id: 'nurtureReply', name: 'Nurture reply', config: { template: 'NURTURE\n\nSend a helpful guide and ask one question.\n\nLead said: {{input}}' } });
      const output = createNode('output', 830, 220, { id: 'leadOutput', name: 'Next step', config: { format: 'text' } });
      workflow.nodes.push(input, check, hot, nurture, output);
      workflow.edges.push(
        { id: 'le1', from: 'leadInput', to: 'intentCheck', when: null },
        { id: 'le2', from: 'intentCheck', to: 'hotReply', when: 'true' },
        { id: 'le3', from: 'intentCheck', to: 'nurtureReply', when: 'false' },
        { id: 'le4', from: 'hotReply', to: 'leadOutput', when: null },
        { id: 'le5', from: 'nurtureReply', to: 'leadOutput', when: null },
      );
      return workflow;
    },
  },
];
