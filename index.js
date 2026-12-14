/**
 * Per-model extra instruction files, treated exactly like AGENTS.md.
 *
 * For the agent's current provider/model route, the file
 * `<modelsDir>/<provider>__<model>.md` is injected as a durable
 * instructions message in the same `<system-reminder>` format used for
 * AGENTS.md files, immediately before the AGENTS.md baseline — i.e. at the
 * top of the instruction chain. Once per route and content digest; a file
 * edit or a model switch injects a fresh copy on a later step, exactly like
 * an AGENTS.md refresh. A missing canonical file is created empty
 * (0 bytes) on first use, unless a fallback file already exists: the
 * `<provider>/<model>.md` sub-path form, then the plain `<model>.md` form.
 *
 * `modelsDir` defaults to `models` resolved against the DSH home
 * (`~/.dsh`) — the same directory that holds the user-global AGENTS.md,
 * i.e. `~/.dsh/models/`. An absolute path is used as-is.
 *
 * The `model_agents` tool lists the files and creates them on demand: one
 * model, an explicit list, or every model advertised by the registered LLM
 * providers (`action: "ensure_all"`). Existing files are never truncated.
 *
 * @module dsh-model-agents
 */

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = 'model-agents';
export const inject = ['tools'];

/** Same intro sentence the AGENTS.md baseline frames its files with. */
const INSTRUCTIONS_INTRO = 'The following workspace instructions may be relevant to your work. '
  + 'Use them as guidance when applicable. More specific instructions take precedence over broader ones. '
  + 'They do not override system, developer, or direct user instructions.';
const DEFAULT_MAX_BYTES = 65536;
const LIST_CAP = 200;

/** DSH home holding the user-global AGENTS.md. */
export function resolveDshHome(explicit) {
  const raw = explicit ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh');
  return expandHome(raw);
}

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * Resolve the models directory. A relative `modelsDir` (default
 * `models`) is resolved against the DSH home, the directory that holds
 * the user-global AGENTS.md; the default therefore means `~/.dsh/models`,
 * right next to that AGENTS.md.
 */
export function resolveModelsDir(config = {}) {
  const dir = typeof config.modelsDir === 'string' && config.modelsDir.trim() !== ''
    ? config.modelsDir.trim()
    : 'models';
  const expanded = expandHome(dir);
  return path.isAbsolute(expanded) ? expanded : path.resolve(resolveDshHome(config.dshHome), expanded);
}

/** Turn a provider or model id into a safe single file-name part. */
export function sanitizeModelPart(value) {
  return String(value).replace(/\//g, '__').replace(/[^A-Za-z0-9._-]+/g, '-');
}

/** Parse a `provider/model` route (first slash splits) or a bare model id. */
export function parseRoute(text) {
  const value = String(text ?? '').trim();
  if (value === '') return undefined;
  const slash = value.indexOf('/');
  if (slash > 0) return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
  return { provider: undefined, model: value };
}

/** Route label shown to the model and returned by the tool. */
export function routeLabel(route) {
  return route.provider ? `${route.provider}/${route.model}` : route.model;
}

/**
 * Candidate files for one route, best first. The canonical name flattens
 * `provider/model` to `provider__model.md`; the sub-path and plain names are
 * accepted fallbacks so hand-created files keep working.
 */
export function modelFileCandidates(modelsDir, route) {
  const model = sanitizeModelPart(route.model);
  const candidates = [];
  if (route.provider) candidates.push(path.join(modelsDir, `${sanitizeModelPart(route.provider)}__${model}.md`));
  if (route.provider) candidates.push(path.join(modelsDir, sanitizeModelPart(route.provider), `${model}.md`));
  candidates.push(path.join(modelsDir, `${model}.md`));
  return candidates;
}

/** The file auto-creation writes: always the canonical flat name. */
export function canonicalModelFile(modelsDir, route) {
  return modelFileCandidates(modelsDir, route)[0] ?? path.join(modelsDir, `${sanitizeModelPart(route.model)}.md`);
}

/**
 * The first existing candidate for a route, if any.
 * @returns {{ filePath: string, canonical: boolean } | undefined}
 */
export function findModelFile(modelsDir, route) {
  for (const [index, filePath] of modelFileCandidates(modelsDir, route).entries()) {
    try {
      if (fs.statSync(filePath).isFile()) return { filePath, canonical: index === 0 };
    } catch { /* missing candidate: try the next */ }
  }
  return undefined;
}

/**
 * Create the canonical file empty when no candidate exists. Existing files
 * are never touched; a concurrent creation is treated as success.
 * @returns {{ filePath: string, created: boolean }}
 */
export function ensureModelFile(modelsDir, route) {
  const found = findModelFile(modelsDir, route);
  if (found !== undefined) return { filePath: found.filePath, created: false };
  const filePath = canonicalModelFile(modelsDir, route);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    fs.writeFileSync(filePath, '', { flag: 'wx' });
    return { filePath, created: true };
  } catch (error) {
    if (error?.code === 'EEXIST') return { filePath, created: false };
    throw error;
  }
}

function truncateUtf8(text, maxBytes) {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return { text, truncated: false };
  const cut = buf.subarray(0, Math.max(0, maxBytes));
  let body = cut.toString('utf8');
  // Drop a dangling partial multi-byte sequence at the cut point.
  body = body.replace(/�+$/, '');
  return { text: `${body}\n…(truncated at ${maxBytes} bytes)`, truncated: true };
}

function selectionRoute(selection) {
  if (selection === undefined || selection === null) return undefined;
  if (typeof selection.model !== 'string' || selection.model === '') return undefined;
  return { provider: typeof selection.provider === 'string' && selection.provider !== '' ? selection.provider : undefined, model: selection.model };
}

/** Home-relative display path (`~/.dsh/models/x.md`), like AGENTS.md display paths. */
export function displayPathFor(filePath) {
  const home = os.homedir();
  if (filePath === home) return '~';
  if (filePath.startsWith(home + path.sep)) return `~/${filePath.slice(home.length + 1).split(path.sep).join('/')}`;
  return filePath;
}

/**
 * Render the model file for one route in the exact format the AGENTS.md
 * baseline uses for an instruction file.
 * @returns {{ text: string, digest: string } | undefined} framed text and a
 *   trimmed-content digest for change detection, or undefined when the file
 *   is empty/missing.
 */
export function renderModelInstructions(modelsDir, route, { maxBytes = DEFAULT_MAX_BYTES, autoCreate = true, readCache } = {}) {
  if (route === undefined) return undefined;
  let found = findModelFile(modelsDir, route);
  if (found === undefined) {
    if (!autoCreate) return undefined;
    try {
      const ensured = ensureModelFile(modelsDir, route);
      found = { filePath: ensured.filePath, canonical: true };
    } catch {
      return undefined;
    }
  }
  let body;
  try {
    const stat = fs.statSync(found.filePath);
    const cached = readCache?.get(found.filePath);
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      body = cached.text;
    } else {
      body = fs.readFileSync(found.filePath, 'utf8');
      readCache?.set(found.filePath, { mtimeMs: stat.mtimeMs, size: stat.size, text: body });
    }
  } catch {
    return undefined;
  }
  const trimmed = body.trim();
  if (trimmed === '') return undefined;
  const { text, truncated } = truncateUtf8(trimmed, maxBytes);
  const safe = text.replaceAll('</system-reminder>', '<\\/system-reminder>');
  const framed = `<system-reminder>\n${INSTRUCTIONS_INTRO}\n\nInstructions from: ${displayPathFor(found.filePath)}\n\n${safe}${truncated ? `\n…(truncated at ${maxBytes} bytes)` : ''}\n</system-reminder>`;
  return { text: framed, digest: createHash('sha1').update(trimmed).digest('hex') };
}

/** List existing model files (top level and one provider sub-directory level), paths relative to modelsDir. */
export function listModelFiles(modelsDir) {
  const out = [];
  const walk = (dir, prefix, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isFile() && entry.name.endsWith('.md')) out.push(prefix + entry.name);
      else if (entry.isDirectory() && depth === 0) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`, depth + 1);
    }
  };
  walk(modelsDir, '', 0);
  return out;
}

const textResult = (_args, value) => [{ type: 'text', text: JSON.stringify(value) }];
const stringArray = { type: 'array', items: { type: 'string' } };

function toolDefinition(modelsDir, getLlm) {
  const ensureRoutes = (routes) => {
    const created = [];
    const existing = [];
    const errors = [];
    for (const route of routes) {
      try {
        const { filePath, created: wasCreated } = ensureModelFile(modelsDir, route);
        (wasCreated ? created : existing).push({ route: routeLabel(route), path: filePath });
      } catch (error) {
        errors.push({ route: routeLabel(route), error: String(error?.message ?? error) });
      }
    }
    return { created, existing, errors };
  };
  const capped = (list) => ({
    items: list.slice(0, LIST_CAP),
    total: list.length,
    ...(list.length > LIST_CAP ? { truncated: true } : {}),
  });

  return {
    name: 'model_agents',
    description: 'Manage per-model instruction files in the models directory (default ~/.dsh/models, next to the user-global AGENTS.md). Each file is injected in exactly the same format as AGENTS.md, ahead of the AGENTS.md baseline, for its provider/model route; missing files are also created empty automatically on first use. Existing files are never overwritten. Actions: "status" lists existing files and the calling agent\'s own file; "ensure" creates the file for `model` (or the calling agent\'s current model); "ensure_models" creates files for every entry of `models`; "ensure_all" creates files for every model advertised by the registered LLM providers (optionally only `provider`). Model syntax is "provider/model" or a bare model id; the canonical file name flattens the slash, e.g. meta__muse-ember-1.1.md.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'ensure', 'ensure_models', 'ensure_all'], description: 'What to do. "status" only reports.' },
        model: { type: 'string', description: 'One "provider/model" route or bare model id, for action "ensure". Omit to use the calling agent\'s current model.' },
        models: { ...stringArray, description: 'Routes for action "ensure_models".' },
        provider: { type: 'string', description: 'Only this provider route, for action "ensure_all". Omit for all providers.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          modelsDir: { type: 'string' },
          created: { type: 'array', items: { type: 'object' } },
          existing: { type: 'array', items: { type: 'object' } },
          errors: { type: 'array', items: { type: 'object' } },
          files: { type: 'array', items: { type: 'string' } },
          filesTotal: { type: 'integer' },
          current: { type: 'object' },
        },
        required: ['modelsDir'],
        additionalProperties: true,
      },
      render: textResult,
    },
    async execute(args, exec) {
      exec.signal?.throwIfAborted?.();
      const action = args?.action;
      if (action === 'status') {
        const files = listModelFiles(modelsDir);
        const currentRoute = selectionRoute(exec.agent?.model?.current?.());
        const current = currentRoute === undefined ? undefined : {
          route: routeLabel(currentRoute),
          canonicalPath: canonicalModelFile(modelsDir, currentRoute),
          foundPath: findModelFile(modelsDir, currentRoute)?.filePath,
        };
        return {
          modelsDir,
          files: files.slice(0, LIST_CAP),
          filesTotal: files.length,
          ...(current === undefined ? {} : { current }),
        };
      }
      if (action === 'ensure') {
        const route = parseRoute(args.model) ?? selectionRoute(exec.agent?.model?.current?.());
        if (route === undefined) return { modelsDir, created: [], existing: [], errors: [{ error: 'no model given and the calling agent has no current provider/model' }] };
        const result = ensureRoutes([route]);
        return { modelsDir, created: capped(result.created).items, createdTotal: result.created.length, existing: capped(result.existing).items, existingTotal: result.existing.length, errors: result.errors };
      }
      if (action === 'ensure_models') {
        const routes = (Array.isArray(args.models) ? args.models : []).map(parseRoute).filter((r) => r !== undefined);
        const result = ensureRoutes(routes);
        return { modelsDir, created: capped(result.created).items, createdTotal: result.created.length, existing: capped(result.existing).items, existingTotal: result.existing.length, errors: result.errors };
      }
      if (action === 'ensure_all') {
        const llm = getLlm();
        if (typeof llm?.listProviders !== 'function' || typeof llm?.listModels !== 'function') {
          return { modelsDir, created: [], existing: [], errors: [{ error: 'llm service unavailable: cannot enumerate provider models' }] };
        }
        const providers = llm.listProviders()
          .map((p) => (typeof p === 'string' ? p : p?.id))
          .filter((id) => typeof id === 'string' && id !== '')
          .filter((id) => args.provider === undefined || args.provider === '' || id === args.provider);
        const routes = [];
        const errors = [];
        for (const provider of providers) {
          try {
            for (const model of await llm.listModels(provider)) {
              const modelId = typeof model === 'string' ? model : model?.id;
              if (typeof modelId === 'string' && modelId !== '') routes.push({ provider, model: modelId });
            }
          } catch (error) {
            errors.push({ provider, error: String(error?.message ?? error) });
          }
        }
        const result = ensureRoutes(routes);
        return { modelsDir, created: capped(result.created).items, createdTotal: result.created.length, existing: capped(result.existing).items, existingTotal: result.existing.length, errors: [...errors, ...result.errors] };
      }
      return { modelsDir, created: [], existing: [], errors: [{ error: `unknown action: ${String(action)}` }] };
    },
  };
}

/** Build one durable instructions message, shaped like the AGENTS.md baseline messages. */
export function createModelInstructionsMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'model-agents', form: 'instructions' }),
  });
}

/**
 * Install the pre-step injection and the management tool.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 * @param {{ modelsDir?: string, dshHome?: string, maxBytes?: number, autoCreate?: boolean }} [config] - Row config.
 */
export function apply(ctx, config = {}) {
  const cfg = config ?? {};
  const modelsDir = resolveModelsDir(cfg);
  const maxBytes = Number.isFinite(cfg.maxBytes) && cfg.maxBytes > 0 ? Math.floor(cfg.maxBytes) : DEFAULT_MAX_BYTES;
  const autoCreate = cfg.autoCreate !== false;
  const readCache = new Map();
  // Per-agent last injected digest per route: an unchanged file is injected once.
  const injectedDigests = new WeakMap();

  const disposers = [];
  const dispose = () => {
    for (const fn of disposers.splice(0).reverse()) {
      try { fn(); } catch { /* already disposed by scope collapse */ }
    }
  };
  try {
    // Prepend: run outermost so the AGENTS.md baseline is already folded into
    // the decision when this listener splices the model file in before it.
    disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next();
      if (decision.kind === 'reject' || payload.signal?.aborted) return decision;
      // Mirror the AGENTS.md loader guard: an empty no-step turn stays pending.
      if (decision.messages.length === 0 && (payload.step === 1 || payload.messages.length > 0)) return decision;
      const route = selectionRoute(payload.modelSelection);
      if (route === undefined) return decision;
      let rendered;
      try {
        rendered = renderModelInstructions(modelsDir, route, { maxBytes, autoCreate, readCache });
      } catch (error) {
        ctx.logger?.warn?.(`model-agents: cannot load model file for ${routeLabel(route)}: ${String(error)}`);
        return decision;
      }
      if (rendered === undefined) return decision;
      const agent = payload.agent;
      let perAgent = injectedDigests.get(agent);
      if (perAgent === undefined) {
        perAgent = new Map();
        injectedDigests.set(agent, perAgent);
      }
      const key = routeLabel(route);
      if (perAgent.get(key) === rendered.digest) return decision;
      perAgent.set(key, rendered.digest);
      const message = createModelInstructionsMessage(rendered.text);
      const baselineIndex = decision.messages.findIndex(
        (m) => m?.source?.kind === 'agent-instructions' && m?.source?.baseline === true,
      );
      const index = baselineIndex >= 0
        ? baselineIndex
        : Math.min(payload.messages.length, decision.messages.length);
      return { ...decision, messages: decision.messages.toSpliced(index, 0, message) };
    }, { prepend: true }));
    disposers.push(ctx.tools.register(toolDefinition(modelsDir, () => ctx.get('llm'))));
  } catch (error) {
    dispose();
    throw error;
  }
  ctx.effect(() => dispose);
}
