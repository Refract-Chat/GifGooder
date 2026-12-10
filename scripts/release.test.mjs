import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

const script = resolve(import.meta.dirname, 'release.sh');
const root = mkdtempSync(join(tmpdir(), 'release-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const identity = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...identity } }).trim();

let n = 0;
/** A repo whose main branch (as the CI clone sees it, origin/main) has the given tags on successive commits. */
function repo(tags = []) {
  const dir = join(root, `repo-${n++}`);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const commit = (msg) => {
    git(dir, 'commit', '-q', '--allow-empty', '-m', msg);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const first = commit('first');
  for (const t of tags) {
    commit(`release ${t}`);
    git(dir, 'tag', t);
  }
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { dir, first, commit, git: (...a) => git(dir, ...a) };
}

/** Run `release.sh meta`; returns the variables written, or { error } with what it printed. */
function meta(dir, env = {}) {
  const out = join(root, `out-${n++}.env`);
  try {
    execFileSync('sh', [script, 'meta', out], { cwd: dir, env: { PATH: process.env.PATH, HOME: root, ...env }, stdio: 'pipe' });
  } catch (err) {
    return { error: String(err.stderr) };
  }
  return Object.fromEntries(
    readFileSync(out, 'utf8')
      .trim()
      .split('\n')
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

describe('a tag', () => {
  it('is a stable release: its version, the latest channel, and the minor + latest tags', () => {
    const r = repo(['v1.9.10', 'v1.9.11']);
    assert.deepEqual(meta(r.dir, { CI_COMMIT_TAG: 'v1.9.11', CI_COMMIT_SHA: r.git('rev-parse', 'HEAD') }), {
      RELEASE_VERSION: '1.9.11',
      RELEASE_CHANNEL: 'latest',
      RELEASE_PREVIOUS: 'v1.9.10',
      DOCKER_TAGS: '1.9,latest',
    });
  });

  it('compares versions numerically, not alphabetically', () => {
    const r = repo(['v1.9.0', 'v1.10.0']);
    const m = meta(r.dir, { CI_COMMIT_TAG: 'v1.10.0', CI_COMMIT_SHA: r.git('rev-parse', 'HEAD') });
    assert.equal(m.RELEASE_VERSION, '1.10.0');
    assert.equal(m.RELEASE_PREVIOUS, 'v1.9.0');
    assert.equal(m.DOCKER_TAGS, '1.10,latest');
  });

  it('the first release has no previous tag, so the changelog starts at the first commit', () => {
    const r = repo(['v0.1.0']);
    const m = meta(r.dir, { CI_COMMIT_TAG: 'v0.1.0', CI_COMMIT_SHA: r.git('rev-parse', 'HEAD') });
    assert.equal(m.RELEASE_PREVIOUS, r.first);
  });

  it('must look like vX.Y.Z', () => {
    for (const bad of ['1.2.3', 'v1.2', 'v1.2.3-rc1', 'release-1', 'v1.2.3.4']) {
      const r = repo();
      r.git('tag', bad);
      const m = meta(r.dir, { CI_COMMIT_TAG: bad, CI_COMMIT_SHA: r.git('rev-parse', 'HEAD') });
      assert.match(m.error, /not of the form vX\.Y\.Z/, bad);
    }
  });

  it('must be on main', () => {
    const r = repo(['v1.0.0']);
    r.git('checkout', '-q', '-b', 'feature');
    r.commit('off main');
    r.git('tag', 'v1.1.0');
    const m = meta(r.dir, { CI_COMMIT_TAG: 'v1.1.0', CI_COMMIT_SHA: r.git('rev-parse', 'HEAD') });
    assert.match(m.error, /not on main/);
  });

  it('must be newer than every existing release', () => {
    const r = repo(['v1.5.0']);
    r.git('tag', 'v1.4.9');
    const m = meta(r.dir, { CI_COMMIT_TAG: 'v1.4.9', CI_COMMIT_SHA: r.git('rev-parse', 'HEAD') });
    assert.match(m.error, /not newer than every release \(newest is v1\.5\.0\)/);
  });

  it('fails clearly when the clone has no origin/main', () => {
    const r = repo(['v1.0.0']);
    r.git('update-ref', '-d', 'refs/remotes/origin/main');
    assert.match(meta(r.dir, { CI_COMMIT_TAG: 'v1.0.0', CI_COMMIT_SHA: r.git('rev-parse', 'HEAD') }).error, /origin\/main not found/);
  });
});

describe('a develop build', () => {
  it('is the next patch after the latest release, tagged with the pipeline number', () => {
    const r = repo(['v1.9.11']);
    assert.deepEqual(meta(r.dir, { CI_PIPELINE_IID: '413' }), {
      RELEASE_VERSION: '1.9.12-develop.413',
      RELEASE_CHANNEL: 'develop',
      RELEASE_PREVIOUS: 'v1.9.11',
      DOCKER_TAGS: 'develop',
    });
  });

  it('bumps the patch numerically (1.9.9 -> 1.9.10) and finds the newest release by version', () => {
    const r = repo(['v1.9.9', 'v1.2.0']);
    assert.equal(meta(r.dir, { CI_PIPELINE_IID: '2' }).RELEASE_VERSION, '1.9.10-develop.2');
  });

  it('ignores prerelease-looking tags when working out the base version', () => {
    const r = repo(['v1.0.0']);
    r.git('tag', 'v2.0.0-rc1');
    assert.equal(meta(r.dir, { CI_PIPELINE_IID: '5' }).RELEASE_VERSION, '1.0.1-develop.5');
  });

  it('starts from 0.1.0 before any release exists', () => {
    const r = repo();
    const m = meta(r.dir, { CI_PIPELINE_IID: '7' });
    assert.equal(m.RELEASE_VERSION, '0.1.0-develop.7');
    assert.equal(m.RELEASE_PREVIOUS, r.first);
  });
});

it('fails with a usage message for anything else', () => {
  const r = repo();
  assert.throws(
    () => execFileSync('sh', [script, 'bogus'], { cwd: r.dir, stdio: 'pipe', env: { PATH: process.env.PATH } }),
    (err) => err.status === 1 && /usage: release\.sh meta <out\.env>/.test(String(err.stderr)),
  );
});
