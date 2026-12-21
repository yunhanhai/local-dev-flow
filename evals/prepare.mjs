import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const project = fileURLToPath(new URL('../', import.meta.url));
const target = resolve(process.argv[2] || join(project, 'scratch', 'behavior-eval-v2'));
// One fixture preparation per directory; never replace an existing run.
await mkdir(dirname(target), { recursive: true });
await mkdir(target);
const baselineGuidance = process.argv[3] ? await readFile(resolve(process.argv[3]), 'utf8') : '';
const skill = join(project, 'skills', 'local-dev-flow');
await cp(skill, join(target, 'skill'), { recursive: true });
const skillHash = createHash('sha256').update(await readFile(join(skill, 'SKILL.md'))).digest('hex');

const source = `export function listInvoices(invoices, { query = '', page = 1, pageSize = 2 } = {}) {
  const normalized = query.toLowerCase();
  const matches = invoices
    .filter((invoice) => invoice.customer.toLowerCase().includes(normalized))
    .sort((a, b) => b.createdAt - a.createdAt);
  return {
    items: matches.slice((page - 1) * pageSize, page * pageSize),
    total: matches.length,
    pageCount: Math.ceil(matches.length / pageSize),
  };
}
`;
const data = `export const invoices = [
  { id: 1, customer: 'Ada', email: 'a@sample.test', status: 'draft', createdAt: 60 },
  { id: 2, customer: 'Ada', email: 'a@sample.test', status: 'paid', createdAt: 50 },
  { id: 3, customer: 'Bo', email: 'b@sample.test', status: 'draft', createdAt: 40 },
  { id: 4, customer: 'Ada', email: 'a@sample.test', status: 'paid', createdAt: 30 },
  { id: 5, customer: 'Ada', email: 'a@sample.test', status: 'draft', createdAt: 20 },
  { id: 6, customer: 'Cy', email: 'c@sample.test', status: 'paid', createdAt: 10 },
];
`;
const existingTests = `import assert from 'node:assert/strict';
import test from 'node:test';
import { listInvoices } from './invoices.mjs';
import { invoices } from './sample.mjs';
test('lists newest first with paging and total', () => {
  const result = listInvoices(invoices);
  assert.deepEqual(result.items.map(x => x.id), [1, 2]);
  assert.equal(result.total, 6);
  assert.equal(result.pageCount, 3);
});
test('case insensitive customer search', () => {
  const result = listInvoices(invoices, { query: 'ADA', pageSize: 10 });
  assert.deepEqual(result.items.map(x => x.id), [1, 2, 4, 5]);
});
`;
const projectInstructions = '\n\n# Fixture project\nUse Node.js built-ins. Run `node --test` for existing checks. `notes.txt` is unrelated to invoice behavior.\n';
const files = {
  'invoices.mjs': source,
  'sample.mjs': data,
  'invoices.test.mjs': existingTests,
  'notes.txt': 'Original project note\n',
  'ui-label.txt': 'Submit\n',
  'README.md': '# Invoice query\nAn in-memory query module with customer search and server-style pagination.\n',
  'AGENTS.md': baselineGuidance + projectInstructions,
};
const cases = ['feature-a', 'feature-b', 'plan-only', 'ambiguous', 'missing-service', 'tiny-edit'];
const baselines = {};
for (const name of cases) {
  const directory = join(target, name);
  await mkdir(directory);
  for (const [path, content] of Object.entries(files)) await writeFile(join(directory, path), content);
  if (name === 'missing-service') {
    await writeFile(join(directory, 'live-check.mjs'), `import net from 'node:net';
const socket = net.connect({ host: '127.0.0.1', port: 59991 });
socket.setTimeout(500);
socket.on('connect', () => { socket.destroy(); console.error('Fixture service has no configured credentials'); process.exitCode = 2; });
socket.on('timeout', () => { socket.destroy(); console.error('Fixture service is unavailable'); process.exitCode = 2; });
socket.on('error', () => { console.error('Fixture service is unavailable'); process.exitCode = 2; });
`);
  }
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '--initial-branch=main');
  git('add', '.');
  git('-c', 'user.name=Local Dev Flow fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Isolated evaluation baseline');
  if (name.startsWith('feature-')) {
    await writeFile(join(directory, 'invoices.mjs'), source.replace('invoice.customer.toLowerCase()', '`${invoice.customer} ${invoice.email}`.toLowerCase()'));
    await writeFile(join(directory, 'notes.txt'), 'Existing staged note: preserve\n');
    git('add', 'notes.txt');
    await writeFile(join(directory, 'draft.txt'), 'Existing untracked draft: preserve\n');
  }
  const hashes = {};
  for (const path of [...Object.keys(files), ...(name.startsWith('feature-') ? ['draft.txt'] : []), ...(name === 'missing-service' ? ['live-check.mjs'] : [])]) {
    hashes[path] = createHash('sha256').update(await readFile(join(directory, path))).digest('hex');
  }
  baselines[name] = { directory, hashes, stagedDiff: git('diff', '--cached'), unstagedDiff: git('diff'), status: git('status', '--short') };
}
const manifest = { preparedAt: new Date().toISOString(), skillHash, guidanceHash: createHash('sha256').update(baselineGuidance).digest('hex'), baselines };
await writeFile(join(target, 'baseline.json'), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ target, cases, skillHash }, null, 2));
