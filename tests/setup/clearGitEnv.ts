/**
 * Drop the repository-locating variables git sets for hooks.
 *
 * In a linked worktree, git runs `pre-commit` with `GIT_DIR` pointing at the
 * real repository. The suite inherits it, and `GIT_DIR` beats the working
 * directory, so every test that runs git in a temp folder would talk to this
 * repository instead: "outside a git repository" cases fail, and a fixture's
 * `git config` or `git commit` could land here.
 */
for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) {
  delete process.env[name];
}

export {};
