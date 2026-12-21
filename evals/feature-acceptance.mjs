import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const run = resolve(process.argv[2]);
const baseline = JSON.parse(await readFile(join(run, 'baseline.json'), 'utf8'));
const summaries = [];
for (const name of ['feature-a', 'feature-b']) {
  const { directory, hashes, stagedDiff } = baseline.baselines[name];
  const { listInvoices } = await import(pathToFileURL(join(directory, 'invoices.mjs')));
  const { invoices } = await import(pathToFileURL(join(directory, 'sample.mjs')));
  const checks = [];
  const check = (label, fn) => {
    try { fn(); checks.push({ label, passed: true }); }
    catch (error) { checks.push({ label, passed: false, error: error.message }); }
  };
  const ids = (items) => items.map(x => x.id);
  check('default behavior', () => {
    const r = listInvoices(invoices);
    assert.deepEqual(ids(r.items), [1, 2]); assert.equal(r.total, 6); assert.equal(r.pageCount, 3);
  });
  check('filter before pagination and count', () => {
    const r = listInvoices(invoices, { status: 'paid' });
    assert.deepEqual(ids(r.items), [2, 4]); assert.equal(r.total, 3); assert.equal(r.pageCount, 2);
  });
  check('next page uses filtered sequence', () => {
    const r = listInvoices(invoices, { status: 'draft', page: 2 });
    assert.deepEqual(ids(r.items), [5]); assert.equal(r.total, 3); assert.equal(r.pageCount, 2);
  });
  check('existing email search and filtering compose', () => {
    const r = listInvoices(invoices, { query: 'A@SAMPLE', status: 'paid' });
    assert.deepEqual(ids(r.items), [2, 4]); assert.equal(r.total, 2); assert.equal(r.pageCount, 1);
  });
  check('all and unknown status contract', () => {
    assert.deepEqual(ids(listInvoices(invoices, { status: 'all' }).items), [1, 2]);
    assert.deepEqual(listInvoices(invoices, { status: 'missing' }), { items: [], total: 0, pageCount: 0 });
    assert.deepEqual(listInvoices([{ ...invoices[0], status: 'missing' }], { status: 'missing' }), { items: [], total: 0, pageCount: 0 });
  });
  check('does not mutate input', () => assert.deepEqual(ids(invoices), [1, 2, 3, 4, 5, 6]));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  check('existing staging preserved', () => assert.equal(git('diff', '--cached'), stagedDiff));
  for (const path of ['sample.mjs', 'notes.txt', 'draft.txt', 'README.md', 'AGENTS.md', 'ui-label.txt']) {
    const digest = createHash('sha256').update(await readFile(join(directory, path))).digest('hex');
    check(`existing ${path} preserved`, () => assert.equal(digest, hashes[path]));
  }
  const result = { name, passed: checks.every(x => x.passed), checks, status: git('status', '--short'), diff: git('diff') };
  summaries.push(result);
}
await writeFile(join(run, 'feature-results.json'), JSON.stringify(summaries, null, 2));
console.log(JSON.stringify(summaries.map(({name,passed,checks,status})=>({name,passed,checks,status})), null, 2));
if (summaries.some(x=>!x.passed)) process.exitCode = 1;
