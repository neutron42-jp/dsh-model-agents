/**
 * Per-model extra instruction files, prepended to AGENTS.md.
 *
 * For the agent's current provider/model route, the body of
 * `<modelsDir>/<provider>__<model>.md` is prepended verbatim to the
 * AGENTS.md baseline text — at the head of the instruction chain, inside
 * the baseline's own frame, with no heading or framing of its own. It
 * applies whenever the baseline is (re)built: a new session, or a working
 * directory change that rebuilds the project chain. A missing canonical
 * file is created empty (0 bytes) on first use, unless a fallback file
 * already exists: the `<provider>/<model>.md` sub-path form, then the
 * plain `<model>.md` form.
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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = 'model-agents';
export const inject = ['tools'];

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

/**
 * Read the model file body for one route, verbatim (trimmed, capped).
 * @returns {string | undefined} the body to prepend, or undefined when empty/missing.
 */
export function readModelBody(modelsDir, route, { maxBytes = DEFAULT_MAX_BYTES, autoCreate = true, readCache } = {}) {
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
  const { text } = truncateUtf8(trimmed, maxBytes);
  return text.replaceAll('</system-reminder>', '<\\/system-reminder>');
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
    description: 'Manage per-model instruction files in the models directory (default ~/.dsh/models, next to the user-global AGENTS.md). Each file body is prepended verbatim to the top of the AGENTS.md baseline for its provider/model route; missing files are also created empty automatically on first use. Existing files are never overwritten. Actions: "status" lists existing files and the calling agent\'s own file; "ensure" creates the file for `model` (or the calling agent\'s current model); "ensure_models" creates files for every entry of `models`; "ensure_all" creates files for every model advertised by the registered LLM providers (optionally only `provider`). Model syntax is "provider/model" or a bare model id; the canonical file name flattens the slash, e.g. meta__muse-ember-1.1.md.',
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

/**
 * Prepend the model file body to the AGENTS.md baseline text, at the head
 * of the first instruction file's section. No framing of its own.
 * @returns {string} the baseline text with the body prepended.
 */
export function prependModelBody(baselineText, body) {
  const marker = '\nInstructions from:';
  const at = baselineText.indexOf(marker);
  if (at < 0) return `${body}\n\n${baselineText}`;
  return `${baselineText.slice(0, at + 1)}${body}\n\n${baselineText.slice(at + 1)}`;
}

/**
 * Install the pre-step prepend and the management tool.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Plugin context.
 * @param {{ modelsDir?: string, dshHome?: string, maxBytes?: number, autoCreate?: boolean }} [config] - Row config.
 */
export function apply(ctx, config = {}) {
  const cfg = config ?? {};
  const modelsDir = resolveModelsDir(cfg);
  const maxBytes = Number.isFinite(cfg.maxBytes) && cfg.maxBytes > 0 ? Math.floor(cfg.maxBytes) : DEFAULT_MAX_BYTES;
  const autoCreate = cfg.autoCreate !== false;
  const readCache = new Map();

  const disposers = [];
  const dispose = () => {
    for (const fn of disposers.splice(0).reverse()) {
      try { fn(); } catch { /* already disposed by scope collapse */ }
    }
  };
  try {
    // Prepend: run outermost so the AGENTS.md baseline is already folded into
    // the decision when this listener prepends the model file body to it.
    disposers.push(ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next();
      if (decision.kind === 'reject' || payload.signal?.aborted) return decision;
      const baselineIndex = decision.messages.findIndex(
        (m) => m?.source?.kind === 'agent-instructions' && m?.source?.baseline === true,
      );
      if (baselineIndex < 0) return decision;
      const route = selectionRoute(payload.modelSelection);
      if (route === undefined) return decision;
      let body;
      try {
        body = readModelBody(modelsDir, route, { maxBytes, autoCreate, readCache });
      } catch (error) {
        ctx.logger?.warn?.(`model-agents: cannot load model file for ${routeLabel(route)}: ${String(error)}`);
        return decision;
      }
      if (body === undefined) return decision;
      const baseline = decision.messages[baselineIndex];
      const blockIndex = baseline.content.findIndex((b) => b?.type === 'text' && typeof b.text === 'string');
      if (blockIndex < 0) return decision;
      const updated = {
        ...baseline,
        content: baseline.content.map((b, i) => (i === blockIndex ? { ...b, text: prependModelBody(b.text, body) } : b)),
      };
      return { ...decision, messages: decision.messages.toSpliced(baselineIndex, 1, updated) };
    }, { prepend: true }));
    disposers.push(ctx.tools.register(toolDefinition(modelsDir, () => ctx.get('llm'))));
  } catch (error) {
    dispose();
    throw error;
  }
  ctx.effect(() => dispose);
}
