# Per-model instruction files (`dsh-model-agents`)

English | [日本語](README.ja.md)

A DeepSeek Harness (DSH) bundle that gives each model its own extra instruction file, appended to the common `AGENTS.md` instructions.

For each agent's current `provider/model` route, one extra instruction file is read and included in the prompt:

- Location: `modelsDir` (default `models` resolved against the DSH home
  `~/.dsh`, i.e. `~/.dsh/models/`) — the `models/` directory in the same
  place as the user-global `AGENTS.md`.
- Canonical name: `<provider>__<model>.md` with every `/` flattened, e.g.
  `meta__muse-ember-1.1.md`, `commandcode-goat-autosync__amazon__ergo-1.0.md`.
- Fallbacks (read when present, never created): `<provider>/<model>.md`,
  then the plain `<model>.md`.
- A missing file is created empty (0 bytes) the first time a session uses
  that model (`autoCreate: false` disables this). Existing files are never
  truncated or overwritten — you write and edit them yourself.
- The file text is injected in exactly the same format as an AGENTS.md
  file (a durable `<system-reminder>` instructions message with the standard
  intro and an `Instructions from:` header), immediately before the
  AGENTS.md baseline — at the top of the instruction chain. It is injected
  once per route and content; editing the file or switching the model
  injects a fresh copy on a later step, like an AGENTS.md refresh. Content
  is capped by `maxBytes` (default 65536).

## Bulk creation tool: `model_agents`

In any session, ask the agent to call the `model_agents` tool:

- `action: "status"` — list existing files and the calling agent's file.
- `action: "ensure"` — create the file for `model` (`provider/model` or a
  bare model id), or for the calling agent's current model.
- `action: "ensure_models"` — create files for every entry of `models`.
- `action: "ensure_all"` — create files for every model advertised by the
  registered LLM providers; pass `provider` to limit to one route.

## Install

With the DSH plugin manager, install this directory as a local bundle
(**Plugins > Add plugin**, or `install_bundle` with this directory as the
target). The bundle is dependency-free (Node.js built-ins only).

## Configuration

```yaml
- id: model-agents
  name: 'dsh-model-agents'
  config:
    modelsDir: models      # relative to ~/.dsh; absolute paths allowed
    autoCreate: true
    maxBytes: 65536
```

## Limitations

- Reads files through the local filesystem (`node:fs`); profiles with a
  remote/providerless filesystem get no model files.
- Takes effect in sessions started after installation; existing sessions
  keep the plugin revision they started with.
- `ensure_all` enumerates models through the running `llm` service
  (`listProviders` / `listModels`); providers whose catalog cannot be
  listed are reported in `errors` and skipped.

## Test

```sh
node test/model-agents.test.mjs
```

## License

MIT — see [LICENSE](LICENSE).
