import {
  NODE_TYPES, TEMPLATES, createNode, createWorkflow, addEdge,
  validateWorkflow, executeWorkflow, serializeWorkflow, parseWorkflow, generateNodeCode,
} from './core.js';

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'ncab.workflow.v1';

const STRINGS = {
  en: {
    tagline: 'Drag nodes, connect them, run the agent, export the code.',
    import: 'Import', exportJson: 'Export JSON', exportCode: 'Export code', run: '▶ Run agent',
    templates: 'Templates', addNode: 'Add node', llmSettings: 'LLM settings',
    endpoint: 'Endpoint (OpenAI-compatible)', model: 'Model', apiKey: 'API key (this tab only)',
    keyHint: 'The key is kept in memory only. It is never saved, exported, or sent anywhere except your chosen endpoint.',
    runInput: 'Run input', inputText: 'Text for the Input node',
    resetView: 'Reset view', clear: 'Clear canvas',
    canvasHint: 'Drag nodes to move them. Click the ● port on a node, then click a target node to connect. Drag empty space to pan.',
    inspector: 'Inspector', selectNode: 'Select a node to edit it.', connections: 'Connections',
    runLog: 'Run log', notRun: 'Not run yet.', finalOutput: 'Final output',
    copy: 'Copy', download: 'Download', generatedCode: 'Generated Node.js code',
    codeHint: 'Save as agent.mjs, set LLM_API_KEY and LLM_MODEL, then run: node agent.mjs "your input"',
    copyCode: 'Copy code', downloadMjs: 'Download agent.mjs',
    connectFrom: 'Now click the target node…', running: 'Running…',
  },
  bn: {
    tagline: 'Node টানো, connect করো, agent চালাও, code export করো।',
    import: 'Import', exportJson: 'JSON export', exportCode: 'Code export', run: '▶ Agent চালাও',
    templates: 'Template', addNode: 'Node যোগ করো', llmSettings: 'LLM setting',
    endpoint: 'Endpoint (OpenAI-compatible)', model: 'Model', apiKey: 'API key (শুধু এই tab-এ)',
    keyHint: 'Key শুধু memory-তে থাকে। Save বা export হয় না, তোমার endpoint ছাড়া কোথাও যায় না।',
    runInput: 'Run input', inputText: 'Input node-এর লেখা',
    resetView: 'View reset', clear: 'Canvas মুছো',
    canvasHint: 'Node টেনে সরাও। Node-এর ● port-এ click করে target node-এ click করলে connect হবে। খালি জায়গা টানলে pan হবে।',
    inspector: 'Inspector', selectNode: 'Edit করতে node select করো।', connections: 'Connection',
    runLog: 'Run log', notRun: 'এখনো run হয়নি।', finalOutput: 'শেষ output',
    copy: 'Copy', download: 'Download', generatedCode: 'তৈরি Node.js code',
    codeHint: 'agent.mjs নামে save করো, LLM_API_KEY ও LLM_MODEL set করে চালাও: node agent.mjs "তোমার input"',
    copyCode: 'Code copy', downloadMjs: 'agent.mjs download',
    connectFrom: 'এবার target node-এ click করো…', running: 'চলছে…',
  },
};

let lang = 'en';
let workflow = loadInitial();
let selectedId = null;
let connectFrom = null;
let view = { x: 0, y: 0, scale: 1 };
const nodeStatus = new Map();

function loadInitial() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return parseWorkflow(saved);
  } catch { /* fall through to template */ }
  return TEMPLATES[0].workflow();
}

function save() {
  workflow.name = $('workflowName').value.trim() || 'Untitled agent';
  try { localStorage.setItem(STORAGE_KEY, serializeWorkflow(workflow)); } catch { /* storage full/blocked */ }
}

function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 3200);
}

function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function nodeSummary(node) {
  const c = node.config;
  switch (node.type) {
    case 'input': return c.defaultValue || 'Receives the run input text.';
    case 'prompt': return c.template;
    case 'llm': return c.prompt;
    case 'http': return `${c.method} ${c.url}`;
    case 'condition': return `${c.operator.replaceAll('_', ' ')} "${c.value}"`;
    case 'transform': return c.operation === 'template' ? c.template : c.operation.replaceAll('_', ' ');
    case 'memory': return c.text;
    case 'delay': return `Wait ${c.ms} ms`;
    case 'output': return c.format === 'json' ? 'JSON result' : 'Plain text result';
    default: return '';
  }
}

// ---------- Rendering ----------

function renderPalette() {
  $('templateList').innerHTML = TEMPLATES.map((t) => `
    <button class="template-btn" type="button" data-template="${t.id}">
      <strong>${esc(t.title)}</strong><span>${esc(t.description)}</span>
    </button>`).join('');
  $('paletteList').innerHTML = Object.entries(NODE_TYPES).map(([type, meta]) => `
    <button class="palette-btn" type="button" data-add="${type}">
      <span class="palette-dot" style="background:${meta.color}"></span><strong>${esc(meta.label)}</strong>
    </button>`).join('');
  document.querySelectorAll('[data-template]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const template = TEMPLATES.find((t) => t.id === btn.dataset.template);
      workflow = template.workflow();
      selectedId = null; connectFrom = null; nodeStatus.clear();
      $('workflowName').value = workflow.name;
      const input = workflow.nodes.find((n) => n.type === 'input');
      if (input) $('runInput').value = input.config.defaultValue || '';
      save(); renderAll();
      toast(`Template loaded: ${template.title}`);
    });
  });
  document.querySelectorAll('[data-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const offset = (workflow.nodes.length % 6) * 36;
      const node = createNode(btn.dataset.add, 120 + offset, 120 + offset);
      workflow.nodes.push(node);
      selectedId = node.id;
      save(); renderAll();
    });
  });
}

function applyView() {
  $('world').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  $('zoomLabel').textContent = `${Math.round(view.scale * 100)}%`;
}

function renderNodes() {
  const wrap = $('nodes');
  wrap.innerHTML = workflow.nodes.map((node) => {
    const meta = NODE_TYPES[node.type];
    const status = nodeStatus.get(node.id);
    return `
    <article class="node ${node.id === selectedId ? 'selected' : ''} ${node.id === connectFrom ? 'connect-source' : ''}"
      data-node="${node.id}" ${status ? `data-status="${status.status}"` : ''}
      style="left:${node.x}px; top:${node.y}px">
      <div class="node-head">
        <span class="node-dot" style="background:${meta.color}"></span>
        <span>${esc(node.name)}</span>
        <span class="node-type">${esc(meta.label)}</span>
      </div>
      <div class="node-body">${esc(nodeSummary(node))}</div>
      ${status ? `<div class="node-status ${status.status}">${esc(status.status)}${status.branch ? ` · ${esc(status.branch)}` : ''}</div>` : ''}
      <button class="port" type="button" data-port="${node.id}" title="Connect from here" aria-label="Connect from ${esc(node.name)}">●</button>
    </article>`;
  }).join('');
  wrap.querySelectorAll('[data-node]').forEach((el) => {
    el.addEventListener('pointerdown', (event) => startNodeDrag(event, el.dataset.node));
    el.addEventListener('click', () => onNodeClick(el.dataset.node));
  });
  wrap.querySelectorAll('[data-port]').forEach((el) => {
    el.addEventListener('pointerdown', (event) => event.stopPropagation());
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      connectFrom = el.dataset.port;
      $('connectHint').textContent = STRINGS[lang].connectFrom;
      renderNodes();
    });
  });
  renderEdges();
}

function renderEdges() {
  const byId = new Map(workflow.nodes.map((n) => [n.id, n]));
  $('edges').innerHTML = workflow.edges.map((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) return '';
    const x1 = from.x + 190; const y1 = from.y + 42;
    const x2 = to.x; const y2 = to.y + 42;
    const bend = Math.max(50, Math.abs(x2 - x1) / 2);
    const cls = edge.when ? `branch-${edge.when}` : '';
    const label = edge.when
      ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle">${edge.when}</text>` : '';
    return `<path class="${cls}" d="M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}"></path>${label}`;
  }).join('');
}

const FIELD_DEFS = {
  input: [['defaultValue', 'Default value', 'textarea']],
  prompt: [['template', 'Template — use {{input}}', 'textarea']],
  llm: [['system', 'System prompt', 'textarea'], ['prompt', 'User prompt — use {{input}}', 'textarea'], ['temperature', 'Temperature (0–2)', 'number']],
  http: [['method', 'Method', 'select:GET,POST,PUT,PATCH,DELETE'], ['url', 'URL — use {{input}}', 'text'], ['headers', 'Headers (JSON)', 'textarea'], ['body', 'Body — use {{input}}', 'textarea']],
  condition: [['operator', 'Operator', 'select:contains,not_contains,equals,not_equals,starts_with,ends_with,greater_than,less_than,greater_or_equal,less_or_equal,is_empty,not_empty,matches'], ['value', 'Compare with', 'text']],
  transform: [['operation', 'Operation', 'select:template,uppercase,lowercase,trim,replace,json_pick,prefix,suffix,slugify,word_count'], ['template', 'Template / prefix / suffix', 'textarea'], ['find', 'Find (replace)', 'text'], ['replace', 'Replace with', 'text'], ['jsonPath', 'JSON path, e.g. items.0.name', 'text']],
  memory: [['text', 'Note added before the input', 'textarea']],
  delay: [['ms', 'Wait (milliseconds, max 60000)', 'number']],
  output: [['format', 'Format', 'select:text,json']],
};

function renderInspector() {
  const body = $('inspectorBody');
  const node = workflow.nodes.find((n) => n.id === selectedId);
  if (!node) {
    body.innerHTML = `<p class="hint">${esc(STRINGS[lang].selectNode)}</p>`;
  } else {
    const fields = FIELD_DEFS[node.type].map(([key, label, kind]) => {
      const value = node.config[key] ?? '';
      if (kind === 'textarea') {
        return `<label class="field"><span>${esc(label)}</span><textarea rows="3" data-field="${key}">${esc(value)}</textarea></label>`;
      }
      if (kind.startsWith('select:')) {
        const options = kind.slice(7).split(',').map((opt) =>
          `<option value="${opt}" ${opt === value ? 'selected' : ''}>${opt.replaceAll('_', ' ')}</option>`).join('');
        return `<label class="field"><span>${esc(label)}</span><select data-field="${key}">${options}</select></label>`;
      }
      return `<label class="field"><span>${esc(label)}</span><input type="${kind}" data-field="${key}" value="${esc(value)}"></label>`;
    }).join('');
    body.innerHTML = `
      <label class="field"><span>Node name</span><input type="text" id="nodeName" value="${esc(node.name)}"></label>
      ${fields}
      <div class="inspector-actions">
        <button class="btn small" type="button" id="duplicateNode">Duplicate</button>
        <button class="btn small danger" type="button" id="deleteNode">Delete node</button>
      </div>`;
    $('nodeName').addEventListener('input', (e) => { node.name = e.target.value; save(); renderNodes(); renderEdgeList(); });
    body.querySelectorAll('[data-field]').forEach((el) => {
      el.addEventListener('input', () => {
        node.config[el.dataset.field] = el.type === 'number' ? Number(el.value) : el.value;
        save(); renderNodes();
      });
      el.addEventListener('change', () => { save(); renderAll(); });
    });
    $('duplicateNode').addEventListener('click', () => {
      const copy = createNode(node.type, node.x + 36, node.y + 36, {
        name: `${node.name} copy`, config: JSON.parse(JSON.stringify(node.config)),
      });
      workflow.nodes.push(copy);
      selectedId = copy.id;
      save(); renderAll();
    });
    $('deleteNode').addEventListener('click', () => {
      workflow.nodes = workflow.nodes.filter((n) => n.id !== node.id);
      workflow.edges = workflow.edges.filter((e) => e.from !== node.id && e.to !== node.id);
      selectedId = null;
      save(); renderAll();
    });
  }
  renderEdgeList();
}

function renderEdgeList() {
  const byId = new Map(workflow.nodes.map((n) => [n.id, n]));
  const list = $('edgeList');
  if (!workflow.edges.length) {
    list.innerHTML = '<p class="hint">No connections yet.</p>';
    return;
  }
  list.innerHTML = workflow.edges.map((edge) => {
    const from = byId.get(edge.from);
    const isCondition = from?.type === 'condition';
    const branchSelect = isCondition ? `
      <select data-branch="${edge.id}" aria-label="Branch">
        <option value="" ${!edge.when ? 'selected' : ''}>always</option>
        <option value="true" ${edge.when === 'true' ? 'selected' : ''}>if true</option>
        <option value="false" ${edge.when === 'false' ? 'selected' : ''}>if false</option>
      </select>` : '';
    return `<div class="edge-item">
      <span>${esc(from?.name || '?')} → ${esc(byId.get(edge.to)?.name || '?')}</span>
      ${branchSelect}
      <button class="btn small danger" type="button" data-delete-edge="${edge.id}">✕</button>
    </div>`;
  }).join('');
  list.querySelectorAll('[data-delete-edge]').forEach((btn) => {
    btn.addEventListener('click', () => {
      workflow.edges = workflow.edges.filter((e) => e.id !== btn.dataset.deleteEdge);
      save(); renderAll();
    });
  });
  list.querySelectorAll('[data-branch]').forEach((select) => {
    select.addEventListener('change', () => {
      const edge = workflow.edges.find((e) => e.id === select.dataset.branch);
      if (edge) edge.when = select.value || null;
      save(); renderAll();
    });
  });
}

function renderAll() {
  renderNodes();
  renderInspector();
  applyView();
}

// ---------- Canvas interaction ----------

function onNodeClick(id) {
  if (connectFrom && connectFrom !== id) {
    try {
      addEdge(workflow, connectFrom, id);
      const source = workflow.nodes.find((n) => n.id === connectFrom);
      if (source?.type === 'condition') toast('Connected. Set “if true / if false” in Connections.');
      else toast('Connected.');
    } catch (error) {
      toast(error.message);
    }
    connectFrom = null;
    $('connectHint').textContent = '';
    selectedId = id;
    save(); renderAll();
    return;
  }
  selectedId = id;
  renderAll();
}

function startNodeDrag(event, id) {
  if (event.target.closest('.port')) return;
  const node = workflow.nodes.find((n) => n.id === id);
  if (!node) return;
  selectedId = id;
  const startX = event.clientX; const startY = event.clientY;
  const originX = node.x; const originY = node.y;
  const move = (e) => {
    node.x = Math.round(originX + (e.clientX - startX) / view.scale);
    node.y = Math.round(originY + (e.clientY - startY) / view.scale);
    renderNodes();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    save(); renderAll();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function setupStage() {
  const stage = $('stage');
  stage.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.node')) return;
    const startX = event.clientX; const startY = event.clientY;
    const originX = view.x; const originY = view.y;
    const move = (e) => {
      view.x = originX + (e.clientX - startX);
      view.y = originY + (e.clientY - startY);
      applyView();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    setZoom(view.scale * (event.deltaY < 0 ? 1.08 : 0.92));
  }, { passive: false });
  $('zoomIn').addEventListener('click', () => setZoom(view.scale * 1.15));
  $('zoomOut').addEventListener('click', () => setZoom(view.scale / 1.15));
  $('zoomReset').addEventListener('click', () => { view = { x: 0, y: 0, scale: 1 }; applyView(); });
  $('clearBtn').addEventListener('click', () => {
    if (!confirm('Clear the whole canvas?')) return;
    workflow = createWorkflow($('workflowName').value.trim() || 'Untitled agent');
    selectedId = null; connectFrom = null; nodeStatus.clear();
    save(); renderAll();
  });
}

function setZoom(scale) {
  view.scale = Math.min(2, Math.max(0.35, scale));
  applyView();
}

// ---------- Run / import / export ----------

function logItem(entry) {
  const log = $('runLog');
  if (log.querySelector('.hint')) log.innerHTML = '';
  const existing = log.querySelector(`[data-log="${entry.id}"]`);
  const html = `<strong>${esc(entry.name)}</strong> — ${esc(entry.status)}${entry.branch ? ` (${esc(entry.branch)})` : ''}
    ${entry.error ? `<pre>${esc(entry.error)}</pre>` : ''}
    ${entry.output ? `<pre>${esc(entry.output.slice(0, 1200))}</pre>` : ''}`;
  if (existing) {
    existing.className = `log-item ${entry.status}`;
    existing.innerHTML = html;
  } else {
    const div = document.createElement('div');
    div.className = `log-item ${entry.status}`;
    div.dataset.log = entry.id;
    div.innerHTML = html;
    log.appendChild(div);
  }
}

async function runAgent() {
  save();
  const validation = validateWorkflow(workflow);
  if (!validation.ok) {
    toast(validation.errors[0]);
    $('runLog').innerHTML = validation.errors.map((e) => `<div class="log-item error">${esc(e)}</div>`).join('');
    return;
  }
  validation.warnings.forEach((w) => toast(w));
  nodeStatus.clear();
  $('runLog').innerHTML = '';
  $('finalOutput').textContent = '';
  const button = $('runBtn');
  button.disabled = true;
  button.textContent = STRINGS[lang].running;
  try {
    const result = await executeWorkflow(workflow, {
      input: $('runInput').value,
      llm: {
        endpoint: $('llmEndpoint').value.trim(),
        model: $('llmModel').value.trim(),
        key: $('llmKey').value.trim(),
      },
      onNode: (entry) => {
        nodeStatus.set(entry.id, entry);
        logItem(entry);
        renderNodes();
      },
    });
    $('finalOutput').textContent = result.output || '(empty output)';
    toast('Run finished.');
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = STRINGS[lang].run;
    renderNodes();
  }
}

function download(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function copyText(text, message) {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    toast('Copy was blocked by the browser. Select the text and copy manually.');
  }
}

function setupActions() {
  $('runBtn').addEventListener('click', runAgent);
  $('workflowName').addEventListener('input', save);
  $('exportJsonBtn').addEventListener('click', () => {
    save();
    download('workflow.json', serializeWorkflow(workflow), 'application/json');
    toast('Workflow JSON downloaded. It contains no API key.');
  });
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      workflow = parseWorkflow(await file.text());
      selectedId = null; nodeStatus.clear();
      $('workflowName').value = workflow.name;
      save(); renderAll();
      toast(`Imported: ${workflow.name}`);
    } catch (error) {
      toast(error.message);
    }
  });
  $('exportCodeBtn').addEventListener('click', () => {
    try {
      $('codeText').value = generateNodeCode(workflow);
      $('codeDialog').showModal();
    } catch (error) {
      toast(error.message);
    }
  });
  $('closeCodeBtn').addEventListener('click', () => $('codeDialog').close());
  $('copyCodeBtn').addEventListener('click', () => copyText($('codeText').value, 'Code copied.'));
  $('downloadCodeBtn').addEventListener('click', () => download('agent.mjs', $('codeText').value));
  $('copyOutputBtn').addEventListener('click', () => copyText($('finalOutput').textContent, 'Output copied.'));
  $('downloadOutputBtn').addEventListener('click', () => download('output.txt', $('finalOutput').textContent));
  $('langToggle').addEventListener('click', () => {
    lang = lang === 'en' ? 'bn' : 'en';
    $('langToggle').textContent = lang === 'en' ? 'বাংলা' : 'English';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      if (STRINGS[lang][key]) el.textContent = STRINGS[lang][key];
    });
    renderInspector();
  });
}

// ---------- Init ----------

$('workflowName').value = workflow.name || 'Untitled agent';
const firstInput = workflow.nodes.find((n) => n.type === 'input');
if (firstInput) $('runInput').value = firstInput.config.defaultValue || '';
renderPalette();
setupStage();
setupActions();
renderAll();
