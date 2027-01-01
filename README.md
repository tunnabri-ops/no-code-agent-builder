# No-code Agent Builder

Build AI agent workflows visually, run them in the browser, and export them as
standalone Node.js code. No install, no account, no build step — the whole app
is static HTML, CSS and JavaScript with zero dependencies.

## Features

- **Visual canvas** — add nodes, drag them around, connect them port-to-node,
  zoom, pan, duplicate and delete. Edges are drawn as curves; condition
  branches are labelled `true` / `false`.
- **Nine node types that really run**
  - *Input* — the text you type in the run panel.
  - *Prompt / Template* — text with `{{input}}`, `{{nodes.<id>}}` placeholders.
  - *LLM* — any OpenAI-compatible chat-completions endpoint, using your own
    endpoint, model and API key.
  - *HTTP Request* — method, URL, JSON headers and body, all templated.
  - *Condition* — contains, equals, numeric comparisons, regex and more;
    downstream edges can be marked "if true" / "if false".
  - *Transform* — template, upper/lowercase, trim, replace, JSON path pick,
    prefix/suffix, slugify and word count. No `eval` anywhere.
  - *Memory Note* — prepends fixed context to the passing text.
  - *Delay* — waits up to 60 seconds.
  - *Output* — plain text or JSON result, copyable and downloadable.
- **Four ready templates** — support reply assistant, content writer, API
  summarizer and lead qualifier (with a real true/false branch).
- **Run engine** — validates the graph (cycles, missing input/output,
  disconnected nodes), executes in dependency order, and shows per-node
  status, output and errors in a live log.
- **Save / load** — autosaves to `localStorage`; import and export workflow
  JSON with validation. Secrets are stripped on export.
- **Code export** — generates a standalone `agent.mjs` that implements the
  same workflow with `fetch`. LLM settings come from environment variables.
- **English / বাংলা UI toggle**, mobile-responsive layout.

## Quick start

Open `index.html` through any static server (ES modules need http, not
`file://`):

```bash
npx serve .
# or
python3 -m http.server 8000
```

Then open the printed URL, pick a template, type a run input and press
**Run agent**. Templates without an LLM node (for example the lead
qualifier) run immediately. For LLM templates, fill in the LLM settings
first.

On GitHub Pages it works as-is: enable Pages for the repository root.

## LLM setup

The LLM node speaks the OpenAI chat-completions format, so it works with
OpenAI and compatible providers (OpenRouter, Groq, Together, a local
LM Studio / Ollama OpenAI-compatible server, and similar):

| Setting  | Example                                            |
| -------- | -------------------------------------------------- |
| Endpoint | `https://api.openai.com/v1/chat/completions`       |
| Model    | `gpt-4o-mini` (or your provider's model name)      |
| API key  | your own key, pasted into the password field       |

The key is kept **in memory only**: it is never written to `localStorage`,
never included in exported JSON or generated code, and is sent only to the
endpoint you typed. Reloading the page clears it.

## Exported code

**Export code** produces a dependency-free Node.js file:

```bash
LLM_API_KEY=sk-... LLM_MODEL=gpt-4o-mini node agent.mjs "your input"
# LLM_ENDPOINT is optional and defaults to OpenAI.
```

Branching, transforms, HTTP calls and delays behave the same as in the
browser runner.

## Workflow JSON

Workflows are plain JSON (`version`, `name`, `nodes`, `edges`). Ready-made
examples live in [`examples/`](examples/) and can be loaded with **Import**.
Node configs never contain API keys; import strips secret-looking fields.

## Development

```bash
node --test tests/core.test.mjs
```

`src/core.js` holds all workflow logic (validation, execution, code
generation) as pure functions; `src/app.js` is only the UI. Tests cover
graph validation, topological order, templating, conditions, transforms,
execution with an injected fake `fetch`, import validation, secret
stripping, and they execute the generated `agent.mjs` to prove it runs.

## Limits, honestly

- **Browser CORS** — HTTP and LLM calls run from your browser, so the target
  site must allow cross-origin requests. Many public APIs do; some LLM
  providers do not. The exported Node.js code has no such restriction.
- **No server** — nothing runs while the tab is closed; there are no
  schedules, webhooks or background agents.
- **One input, text only** — workflows pass text between nodes. Files,
  images and streaming responses are not supported yet.
- **Your key, your bill** — LLM usage is charged by your provider to your
  account. Anyone with the page open and your key pasted in can spend it,
  so treat the tab like a logged-in session.

## License

MIT — see [LICENSE](LICENSE).
