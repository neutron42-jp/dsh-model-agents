import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, resolveModelsDir, canonicalModelFile, parseRoute } from '../index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'model-agents-test-'));
const dshHome = path.join(tmp, '.dsh');
const modelsDir = path.join(dshHome, 'models');

// --- resolveModelsDir: default ../models relative to DSH_HOME ---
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

// --- fake cordis ctx ---
let section;
let tool;
const fakeLlm = {
  listProviders: () => [{ id: 'meta' }, { id: 'river' }],
  listModels: async (p) => p === 'meta'
    ? [{ id: 'muse-ember-1.1' }, { id: 'muse-spark-1.1' }]
    : [{ id: 'deepseek-ai/DeepSeek-V4.1-Flash' }],
};
const ctx = {
  logger: console,
  effect: (fn) => fn(),
  get: (key) => (key === 'llm' ? fakeLlm : undefined),
  systemPrompt: { section: (s) => { section = s; return () => {}; } },
  tools: { register: (t) => { tool = t; return () => {}; } },
};
apply(ctx, { modelsDir, dshHome });
assert.ok(section, 'section registered');
assert.equal(tool.name, 'model_agents');

const execFor = (provider, model) => ({
  signal: new AbortController().signal,
  agent: { model: { current: () => ({ provider, model }) } },
});

// 1. Auto-create on assembly when missing (empty => no text, file created 0 bytes)
const sel = { provider: 'meta', model: 'muse-ember-1.1' };
let text = section.text({ modelSelection: sel, agent: { model: { current: () => sel } } });
assert.equal(text, '', 'empty file contributes nothing');
const canonical = path.join(modelsDir, 'meta__muse-ember-1.1.md');
assert.ok(fs.existsSync(canonical), 'auto-created canonical');
assert.equal(fs.statSync(canonical).size, 0, 'created empty');

// 2. Content now loaded and framed
fs.writeFileSync(canonical, '# Model notes\nBe terse.\n');
text = section.text({ modelSelection: sel });
assert.match(text, /Model-specific instructions \(model: meta\/muse-ember-1\.1\)/);
assert.match(text, /Be terse\./);
assert.match(text, /Instructions from: .*meta__muse-ember-1\.1\.md/);

// 3. Model switch via agent fallback (no modelSelection): other route -> auto-created, empty
const riverSel = { provider: 'river', model: 'deepseek-ai/DeepSeek-V4.1-Flash' };
text = section.text({ agent: { model: { current: () => riverSel } } });
assert.equal(text, '');
assert.ok(fs.existsSync(path.join(modelsDir, 'river__deepseek-ai__DeepSeek-V4.1-Flash.md')), 'second model auto-created');

// 4. Tool ensure_all bulk-creates remaining, never truncates existing
fs.writeFileSync(path.join(modelsDir, 'river__deepseek-ai__DeepSeek-V4.1-Flash.md'), 'keep me\n');
let out = await tool.execute({ action: 'ensure_all' }, execFor('meta', 'muse-ember-1.1'));
assert.equal(out.createdTotal, 1, JSON.stringify(out));
assert.equal(out.created[0].route, 'meta/muse-spark-1.1');
assert.equal(fs.readFileSync(path.join(modelsDir, 'river__deepseek-ai__DeepSeek-V4.1-Flash.md'), 'utf8'), 'keep me\n', 'never truncated');
assert.equal(fs.readFileSync(canonical, 'utf8'), '# Model notes\nBe terse.\n', 'existing content untouched');

// 5. Tool ensure_models + ensure (bare + provider/model) + status
out = await tool.execute({ action: 'ensure_models', models: ['opencode-go/deepseek-v4.1-flash', 'plain-model'] }, execFor('meta', 'x'));
assert.equal(out.createdTotal, 2, JSON.stringify(out));
assert.ok(fs.existsSync(path.join(modelsDir, 'opencode-go__deepseek-v4.1-flash.md')));
assert.ok(fs.existsSync(path.join(modelsDir, 'plain-model.md')));
out = await tool.execute({ action: 'status' }, execFor('meta', 'muse-ember-1.1'));
assert.ok(out.files.includes('meta__muse-ember-1.1.md'), JSON.stringify(out.files));
assert.equal(out.current.route, 'meta/muse-ember-1.1');

// 6. Fallback: plain <model>.md used when canonical absent; no shadowing empty created
const fbDir = path.join(tmp, 'fb'); fs.mkdirSync(fbDir, { recursive: true });
fs.writeFileSync(path.join(fbDir, 'shared-model.md'), 'plain fallback\n');
let section2;
const ctx2 = { ...ctx, systemPrompt: { section: (s) => { section2 = s; return () => {}; } }, tools: { register: () => () => {} } };
apply(ctx2, { modelsDir: fbDir, dshHome });
text = section2.text({ modelSelection: { provider: 'any', model: 'shared-model' } });
assert.match(text, /plain fallback/);
assert.ok(!fs.existsSync(path.join(fbDir, 'any__shared-model.md')), 'fallback not shadowed by empty canonical');

// 7. autoCreate=false: missing stays missing, no text
let section3;
const ctx3 = { ...ctx, systemPrompt: { section: (s) => { section3 = s; return () => {}; } }, tools: { register: () => () => {} } };
apply(ctx3, { modelsDir: fbDir, dshHome, autoCreate: false });
text = section3.text({ modelSelection: { provider: 'nope', model: 'ghost' } });
assert.equal(text, '');
assert.ok(!fs.existsSync(path.join(fbDir, 'nope__ghost.md')));

// 8. Truncation notice with small maxBytes
let section4;
const ctx4 = { ...ctx, systemPrompt: { section: (s) => { section4 = s; return () => {}; } }, tools: { register: () => () => {} } };
apply(ctx4, { modelsDir, dshHome, maxBytes: 20 });
text = section4.text({ modelSelection: sel });
assert.match(text, /truncated at 20 bytes/);

console.log('ALL PASS');
