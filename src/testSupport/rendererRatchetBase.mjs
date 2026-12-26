// NorSaga's fork has no origin/main. Compare against upstream's integrated
// release even in a fresh clone that has no separate upstream remote.
const NORSAGA_UPSTREAM_RELEASE = '7a75f73ec010794d7ce458e7bc297a6c790b4c78';

export function rendererRatchetBase(git) {
  const refs = git(
    'for-each-ref',
    '--format=%(refname)',
    'refs/remotes/origin/main',
    'refs/remotes/upstream/main',
  )
    .trim()
    .split(/\s+/);
  const reference = refs.includes('refs/remotes/upstream/main')
    ? 'upstream/main'
    : refs.includes('refs/remotes/origin/main')
      ? 'origin/main'
      : NORSAGA_UPSTREAM_RELEASE;
  return git('merge-base', 'HEAD', reference).trim();
}
