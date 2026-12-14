import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, resolveModelsDir, canonicalModelFile, parseRoute, insertModelSection } from '../index.js';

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

// --- insertModelSection: one standard file section added at chain head ---
const BASELINE_TEXT = '<system-reminder>\nINTRO\n\nInstructions from: ~/.dsh/AGENTS.md\n\nCOMMON\n</system-reminder>';
assert.equal(
  insertModelSection(BASELINE_TEXT, '~/.dsh/models/x.md', 'MODEL BODY'),
  '<system-reminder>\nINTRO\n\nInstructions from: ~/.dsh/models/x.md\n\nMODEL BODY\n\nInstructions from: ~/.dsh/AGENTS.md\n\nCOMMON\n</system-reminder>');
assert.equal(insertModelSection('no marker here', 'P', 'BODY'), 'Instructions from: P\n\nBODY\n\nno marker here');

// --- fake cordis ctx capturing the pre-step listener and the tool ---
const BASELINE = () => ({
  id: 'baseline',
  role: 'user',
  content: [{ type: 'text', text: BASELINE_TEXT }],
  source: { kind: 'agent-instructions', form: 'instructions', baseline: true },
});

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
  const runStep = async ({ selection, withBaseline = true, kind = 'enter' } = {}) => {
    const decision = {
      kind,
      messages: [...(withBaseline ? [BASELINE()] : [])],
    };
    const payload = { agent, messages: [], step: 1, signal: new AbortController().signal, modelSelection: selection };
    const result = await captured.listener(payload, async () => decision);
    const baseline = result.messages.find((m) => m.source?.kind === 'agent-instructions');
    return { result, baselineText: baseline?.content?.[0]?.text };
  };
  return { captured, agent, runStep };
}

const execFor = (provider, model) => ({
  signal: new AbortController().signal,
  agent: { model: { current: () => ({ provider, model }) } },
});

// Section order helper: model section header must precede the AGENTS.md header.
const sectionOrder = (text, modelHeader) => {
  const m = text.indexOf(modelHeader);
  const a = text.indexOf('Instructions from: ~/.dsh/AGENTS.md');
  return m >= 0 && a >= 0 && m < a;
};

const { captured, runStep } = makeHarness({ modelsDir, dshHome });
const tool = captured.tool;
const sel = { provider: 'meta', model: 'muse-ember-1.1' };
const canonical = path.join(modelsDir, 'meta__muse-ember-1.1.md');
const modelHeader = `Instructions from: ${canonical}`;

// 1. Missing file: auto-created empty, baseline unchanged
let out = await runStep({ selection: sel });
assert.equal(out.baselineText, BASELINE_TEXT, 'no change for empty file');
assert.ok(fs.existsSync(canonical), 'auto-created canonical');
assert.equal(fs.statSync(canonical).size, 0, 'created empty');

// 2. Content present: added as a standard file section at chain head, body verbatim
fs.writeFileSync(canonical, '# Model notes\nBe terse.\n');
out = await runStep({ selection: sel });
assert.equal(out.result.messages.length, 1, 'no extra message');
assert.ok(out.baselineText.includes(`${modelHeader}\n\n# Model notes\nBe terse.\n`), 'verbatim body under standard header');
assert.ok(sectionOrder(out.baselineText, modelHeader), 'model section is first');
assert.equal(out.baselineText.split('Instructions from:').length - 1, 2, 'one section per file');
assert.ok(out.baselineText.startsWith('<system-reminder>\nINTRO\n\n'), 'baseline frame untouched');

// 3. Baseline rebuilt (new session / cwd change): applied again from the file
fs.writeFileSync(canonical, 'edited body\n');
out = await runStep({ selection: sel });
assert.ok(out.baselineText.includes('edited body'));
assert.ok(sectionOrder(out.baselineText, modelHeader));

// 4. Model switch: the new route's file is added
const riverFile = path.join(modelsDir, 'river__deepseek-ai__DeepSeek-V4.1-Flash.md');
fs.mkdirSync(modelsDir, { recursive: true });
fs.writeFileSync(riverFile, 'river notes\n');
out = await runStep({ selection: { provider: 'river', model: 'deepseek-ai/DeepSeek-V4.1-Flash' } });
assert.ok(out.baselineText.includes('river notes'));
assert.ok(sectionOrder(out.baselineText, `Instructions from: ${riverFile}`));

// 5. No baseline in this batch: nothing modified, nothing added
out = await runStep({ selection: sel, withBaseline: false });
assert.equal(out.result.messages.length, 0);

// 6. Reject decision untouched
out = await runStep({ selection: sel, kind: 'reject' });
assert.equal(out.result.kind, 'reject');
assert.equal(out.baselineText, BASELINE_TEXT);

// 7. Fallback: plain <model>.md used when canonical absent; no shadowing empty created
const fbDir = path.join(tmp, 'fb'); fs.mkdirSync(fbDir, { recursive: true });
fs.writeFileSync(path.join(fbDir, 'shared-model.md'), 'plain fallback\n');
const fb = makeHarness({ modelsDir: fbDir, dshHome });
out = await fb.runStep({ selection: { provider: 'any', model: 'shared-model' } });
assert.ok(out.baselineText.includes('plain fallback'));
assert.ok(sectionOrder(out.baselineText, `Instructions from: ${path.join(fbDir, 'shared-model.md')}`));
assert.ok(!fs.existsSync(path.join(fbDir, 'any__shared-model.md')), 'fallback not shadowed by empty canonical');

// 8. autoCreate=false: missing stays missing, baseline unchanged
const noCreate = makeHarness({ modelsDir: fbDir, dshHome, autoCreate: false });
out = await noCreate.runStep({ selection: { provider: 'nope', model: 'ghost' } });
assert.equal(out.baselineText, BASELINE_TEXT);
assert.ok(!fs.existsSync(path.join(fbDir, 'nope__ghost.md')));

// 9. No truncation: a large body is included in full
const bigBody = `${'x'.repeat(70000)}\n`;
fs.writeFileSync(canonical, bigBody);
out = await runStep({ selection: sel });
assert.ok(out.baselineText.includes(bigBody), 'full body included');
assert.ok(!out.baselineText.includes('truncated'), 'no truncation note');

// 10. Tool: ensure_all bulk-creates remaining, never truncates existing
fs.writeFileSync(riverFile, 'keep me\n');
let toolOut = await tool.execute({ action: 'ensure_all' }, execFor('meta', 'muse-ember-1.1'));
assert.equal(toolOut.createdTotal, 1, JSON.stringify(toolOut));
assert.equal(toolOut.created[0].route, 'meta/muse-spark-1.1');
assert.equal(fs.readFileSync(riverFile, 'utf8'), 'keep me\n', 'never truncated');
assert.equal(fs.readFileSync(canonical, 'utf8'), bigBody, 'existing content untouched');

// 11. Tool: ensure_models + status
toolOut = await tool.execute({ action: 'ensure_models', models: ['opencode-go/deepseek-v4.1-flash', 'plain-tool-model'] }, execFor('meta', 'x'));
assert.equal(toolOut.createdTotal, 2, JSON.stringify(toolOut));
assert.ok(fs.existsSync(path.join(modelsDir, 'opencode-go__deepseek-v4.1-flash.md')));
assert.ok(fs.existsSync(path.join(modelsDir, 'plain-tool-model.md')));
toolOut = await tool.execute({ action: 'status' }, execFor('meta', 'muse-ember-1.1'));
assert.ok(toolOut.files.includes('meta__muse-ember-1.1.md'), JSON.stringify(toolOut.files));
assert.equal(toolOut.current.route, 'meta/muse-ember-1.1');

console.log('ALL PASS');
