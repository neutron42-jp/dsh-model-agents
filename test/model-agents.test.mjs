import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, resolveModelsDir, canonicalModelFile, parseRoute } from '../index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'model-agents-test-'));
const dshHome = path.join(tmp, '.dsh');
const modelsDir = path.join(dshHome, 'models');

// --- resolveModelsDir: default models under DSH_HOME (next to AGENTS.md) ---
assert.equal(resolveModelsDir({ dshHome }), modelsDir, 'default models under DSH_HOME');
assert.equal(resolveModelsDir({ dshHome, modelsDir: '/abs/x' }), '/abs/x');
assert.equal(resolveModelsDir({ dshHome, modelsDir: 'sub/dir' }), path.join(dshHome, 'sub/dir'));

// --- canonical naming ---
assert.equal(
  canonicalModelFile(modelsDir, { provider: 'meta', model: 'muse-ember-1.1' }),
  path.join(modelsDir, 'meta__muse-ember-1.1.md'));
assert.equal(
  canonicalModelFile(modelsDir, { provider: 'p', model: 'a/b' }),
  path.join(modelsDir, 'p__a__b.md'));
assert.deepEqual(parseRoute('meta/muse-ember-1.1'), { provider: 'meta', model: 'muse-ember-1.1' });
assert.deepEqual(parseRoute('bare'), { provider: undefined, model: 'bare' });

// --- fake cordis ctx capturing the pre-step listener and the tool ---
function makeHarness(config) {
  const captured = {};
  const fakeLlm = {
    listProviders: () => [{ id: 'meta' }, { id: 'river' }],
    listModels: async (p) => p === 'meta'
      ? [{ id: 'muse-ember-1.1' }, { id: 'muse-spark-1.1' }]
      : [{ id: 'deepseek-ai/DeepSeek-V4.1-Flash' }],
  };
  const ctx = {
    logger: { warn: () => {} },
    effect: (fn) => fn(),
    get: (key) => (key === 'llm' ? fakeLlm : undefined),
    on: (event, fn) => { captured.listener = fn; return () => {}; },
    tools: { register: (t) => { captured.tool = t; return () => {}; } },
  };
  apply(ctx, config);
  assert.equal(typeof captured.listener, 'function', 'pre-step listener registered');
  assert.equal(captured.tool.name, 'model_agents');

  const agent = { model: { current: () => ({ provider: 'meta', model: 'muse-ember-1.1' }) } };
  const runStep = async ({ selection, claimed = [], withBaseline = true, kind = 'enter', step = 1 } = {}) => {
    const decision = {
      kind,
      messages: [
        ...claimed,
        ...(withBaseline && kind === 'enter'
          ? [{ id: 'baseline', role: 'user', content: [], source: { kind: 'agent-instructions', form: 'instructions', baseline: true } }]
          : []),
      ],
    };
    const payload = { agent, messages: claimed, step, signal: new AbortController().signal, modelSelection: selection };
    return captured.listener(payload, async () => decision);
  };
  return { captured, agent, runStep };
}

const execFor = (provider, model) => ({
  signal: new AbortController().signal,
  agent: { model: { current: () => ({ provider, model }) } },
});

const { captured: _c, runStep } = makeHarness({ modelsDir, dshHome });
const tool = _c.tool;
const sel = { provider: 'meta', model: 'muse-ember-1.1' };
const claimedUser = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } };
const canonical = path.join(modelsDir, 'meta__muse-ember-1.1.md');

// 1. Missing file: auto-created empty, nothing injected
let decision = await runStep({ selection: sel, claimed: [claimedUser] });
assert.equal(decision.messages.length, 2, 'no injection for empty file');
assert.ok(fs.existsSync(canonical), 'auto-created canonical');
assert.equal(fs.statSync(canonical).size, 0, 'created empty');

// 2. Content present: injected in exact AGENTS.md format, before the baseline
fs.writeFileSync(canonical, '# Model notes\nBe terse.\n');
decision = await runStep({ selection: sel, claimed: [claimedUser] });
assert.equal(decision.messages.length, 3, 'one message injected');
const injected = decision.messages[1];
assert.equal(decision.messages[2].source.kind, 'agent-instructions', 'injected before baseline');
assert.equal(injected.role, 'user');
assert.deepEqual(injected.source, { kind: 'model-agents', form: 'instructions' });
const text = injected.content[0].text;
assert.ok(text.startsWith('<system-reminder>\nThe following workspace instructions may be relevant to your work.'), text.slice(0, 80));
assert.ok(text.includes(`Instructions from: ${canonical}`), 'display path header');
assert.ok(text.includes('# Model notes\nBe terse.'));
assert.ok(text.endsWith('</system-reminder>'));

// 3. Unchanged digest: not injected again
decision = await runStep({ selection: sel, claimed: [claimedUser] });
assert.equal(decision.messages.length, 2, 'no re-injection when unchanged');

// 4. File edited: injected again with new content
fs.writeFileSync(canonical, '# Model notes\nBe verbose.\n');
decision = await runStep({ selection: sel, claimed: [claimedUser] });
assert.equal(decision.messages.length, 3, 're-injected after edit');
assert.ok(decision.messages[1].content[0].text.includes('Be verbose.'));

// 5. Model switch: the new route's file is injected
const riverFile = path.join(modelsDir, 'river__deepseek-ai__DeepSeek-V4.1-Flash.md');
fs.mkdirSync(modelsDir, { recursive: true });
fs.writeFileSync(riverFile, 'river notes\n');
decision = await runStep({ selection: { provider: 'river', model: 'deepseek-ai/DeepSeek-V4.1-Flash' }, claimed: [claimedUser] });
assert.equal(decision.messages.length, 3, 'model switch injects new route');
assert.ok(decision.messages[1].content[0].text.includes('river notes'));

// 6. Reject decision is untouched
decision = await runStep({ selection: sel, claimed: [], kind: 'reject' });
assert.equal(decision.kind, 'reject');
assert.equal(decision.messages.length, 0);

// 7. Fallback: plain <model>.md used when canonical absent; no shadowing empty created
const fbDir = path.join(tmp, 'fb'); fs.mkdirSync(fbDir, { recursive: true });
fs.writeFileSync(path.join(fbDir, 'shared-model.md'), 'plain fallback\n');
const fb = makeHarness({ modelsDir: fbDir, dshHome });
decision = await fb.runStep({ selection: { provider: 'any', model: 'shared-model' }, claimed: [claimedUser] });
assert.ok(decision.messages[1].content[0].text.includes('plain fallback'));
assert.ok(!fs.existsSync(path.join(fbDir, 'any__shared-model.md')), 'fallback not shadowed by empty canonical');

// 8. autoCreate=false: missing stays missing, nothing injected
const noCreate = makeHarness({ modelsDir: fbDir, dshHome, autoCreate: false });
decision = await noCreate.runStep({ selection: { provider: 'nope', model: 'ghost' }, claimed: [claimedUser] });
assert.equal(decision.messages.length, 2);
assert.ok(!fs.existsSync(path.join(fbDir, 'nope__ghost.md')));

// 9. Truncation inside the frame with small maxBytes
const tiny = makeHarness({ modelsDir, dshHome, maxBytes: 20 });
decision = await tiny.runStep({ selection: sel, claimed: [claimedUser] });
assert.match(decision.messages[1].content[0].text, /truncated at 20 bytes/);
assert.ok(decision.messages[1].content[0].text.endsWith('</system-reminder>'));

// 10. Tool: ensure_all bulk-creates remaining, never truncates existing
fs.writeFileSync(riverFile, 'keep me\n');
let out = await tool.execute({ action: 'ensure_all' }, execFor('meta', 'muse-ember-1.1'));
assert.equal(out.createdTotal, 1, JSON.stringify(out));
assert.equal(out.created[0].route, 'meta/muse-spark-1.1');
assert.equal(fs.readFileSync(riverFile, 'utf8'), 'keep me\n', 'never truncated');
assert.equal(fs.readFileSync(canonical, 'utf8'), '# Model notes\nBe verbose.\n', 'existing content untouched');

// 11. Tool: ensure_models + status
out = await tool.execute({ action: 'ensure_models', models: ['opencode-go/deepseek-v4.1-flash', 'plain-tool-model'] }, execFor('meta', 'x'));
assert.equal(out.createdTotal, 2, JSON.stringify(out));
assert.ok(fs.existsSync(path.join(modelsDir, 'opencode-go__deepseek-v4.1-flash.md')));
assert.ok(fs.existsSync(path.join(modelsDir, 'plain-tool-model.md')));
out = await tool.execute({ action: 'status' }, execFor('meta', 'muse-ember-1.1'));
assert.ok(out.files.includes('meta__muse-ember-1.1.md'), JSON.stringify(out.files));
assert.equal(out.current.route, 'meta/muse-ember-1.1');

console.log('ALL PASS');
