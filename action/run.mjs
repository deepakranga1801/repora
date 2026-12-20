// The GitHub Action: compares a pull request with the version before it and comments on it. The code of the pull request
// is only read. All arguments are passed to programs as lists, never through a shell.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MARK = '<!-- repora-review -->';
const MAX_COMMENT = 65_000; // GitHub's limit is 65,536
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli', 'index.js');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
/** What git says, or undefined if it fails. */
const tryGit = (cwd, ...args) => { try { return git(cwd, ...args).trim(); } catch { return undefined; } };

/** The commit that the change starts from. GitHub checks out a merge of both sides, whose first parent is the target branch. */
export function baseOf(cwd, baseSha) {
  const head = tryGit(cwd, 'rev-parse', 'HEAD');
  if (tryGit(cwd, 'rev-parse', '--is-shallow-repository') === 'true') tryGit(cwd, 'fetch', '--no-tags', '--quiet', '--depth=2', 'origin', head);
  if (tryGit(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD^2')) return tryGit(cwd, 'rev-parse', 'HEAD^1');
  if (!/^[0-9a-f]{40,64}$/.test(baseSha ?? '')) throw new Error('The commit to compare with is unknown. Run this action on "pull_request".');
  if (tryGit(cwd, 'cat-file', '-e', `${baseSha}^{commit}`) === undefined) tryGit(cwd, 'fetch', '--no-tags', '--quiet', '--depth=1', 'origin', baseSha);
  return tryGit(cwd, 'merge-base', baseSha, 'HEAD') || baseSha;
}

/** Writes the report. Returns its text and whether a rule is newly broken. */
export function review({ cwd, project = '.', baseSha, limit = '15', work }) {
  const root = path.resolve(cwd, project), inside = path.relative(cwd, root);
  if (inside.split(path.sep)[0] === '..' || path.isAbsolute(inside)) throw new Error('"path" must be inside the repository');
  const base = baseOf(cwd, baseSha), before = path.join(work, 'before'), diff = path.join(work, 'change.diff'), report = path.join(work, 'repora-review.md');
  fs.writeFileSync(diff, git(cwd, '-c', 'core.quotepath=off', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', base, 'HEAD', '--', project));
  git(cwd, '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', before, base);
  try {
    const earlier = path.join(before, project), args = [CLI, 'review', root, '--diff', diff, '--out', report, '--limit', limit, '--no-cache', '--quiet'];
    if (fs.existsSync(earlier)) args.push('--compare-to', earlier);
    const r = spawnSync(process.execPath, args, { cwd: work, encoding: 'utf8' });
    if ((r.status !== 0 && r.status !== 1) || !fs.existsSync(report)) throw new Error(`The review failed: ${r.stderr || r.error?.message}`);
    return { report, text: fs.readFileSync(report, 'utf8'), broken: r.status === 1 };
  } finally { tryGit(cwd, 'worktree', 'remove', '--force', before); }
}

/** Writes the comment, or updates the one written earlier, so that a pull request has only one. */
export async function comment({ api, repo, pull, token, text, request = fetch }) {
  const call = async (method, url, body) => {
    const r = await request(`${api}${url}`, { method, body: body && JSON.stringify(body), headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'repora-action' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status} to ${method} ${url}`);
    return r.json();
  };
  const cut = text.length > MAX_COMMENT ? `${text.slice(0, MAX_COMMENT)}\n\n…the rest is in the job summary.` : text;
  let mine;
  for (let page = 1; !mine && page <= 30; page++) {
    const found = await call('GET', `/repos/${repo}/issues/${pull}/comments?per_page=100&page=${page}`);
    mine = found.find((c) => c.user?.type === 'Bot' && c.body?.startsWith(MARK));
    if (found.length < 100) break;
  }
  const body = { body: `${MARK}\n${cut}` };
  return mine ? call('PATCH', `/repos/${repo}/issues/comments/${mine.id}`, body) : call('POST', `/repos/${repo}/issues/${pull}/comments`, body);
}

async function main(env) {
  const work = fs.mkdtempSync(path.join(env.RUNNER_TEMP || os.tmpdir(), 'repora-'));
  const { report, text, broken } = review({ cwd: env.GITHUB_WORKSPACE || process.cwd(), project: env.REPORA_PATH || '.', baseSha: env.REPORA_BASE, limit: env.REPORA_LIMIT || '15', work });
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `report=${report}\nbroken-rules=${broken}\n`);
  if (env.REPORA_COMMENT !== 'false' && /^\d+$/.test(env.REPORA_PULL ?? '')) {
    try {
      await comment({ api: env.GITHUB_API_URL || 'https://api.github.com', repo: env.GITHUB_REPOSITORY, pull: env.REPORA_PULL, token: env.REPORA_TOKEN, text });
    } catch (e) { // a pull request from a fork gets a token that may only read
      console.log(`::warning::The comment was not written (${e.message}). It needs "permissions: pull-requests: write", and cannot be written for a fork. The report is in the job summary.`);
    }
  }
  if (broken && env.REPORA_FAIL !== 'false') { console.log('::error::This change newly breaks an architecture rule. The report is in the job summary.'); process.exitCode = 1; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.env).catch((e) => { console.log(`::error::${e.message.replace(/[\r\n]+/g, ' ')}`); process.exitCode = 1; });
}
