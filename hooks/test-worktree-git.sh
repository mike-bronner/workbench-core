#!/usr/bin/env bash
set -u
HOOKS_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HOOKS_DIR/.." && pwd)"
FIXTURE="$ROOT/tests/worktree-git-cases.ts"
RECORDER="$ROOT/tests/worktree-git-record.ts"

command -v node >/dev/null 2>&1 || { echo "FAIL: node is not on PATH, so tests/worktree-git-cases.ts cannot be checked against a real linked worktree"; exit 1; }
unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE

if [ "${1:-}" = "--write" ]; then
  RECORDED="$(node --no-warnings "$RECORDER" "${2:-/dev/null}")" || exit 1
  printf '%s\n' "$RECORDED" > "$FIXTURE"
  echo "wrote $FIXTURE"
  exit 0
fi

RECORDED="$(node --no-warnings "$RECORDER")" || { echo "  ❌ the recorder could not build the linked worktree"; exit 1; }
if [ "$RECORDED" = "$(cat "$FIXTURE")" ]; then
  echo "  ✅ tests/worktree-git-cases.ts holds what git answers in a real linked worktree and its main checkout"
  exit 0
fi
echo "  ❌ tests/worktree-git-cases.ts is stale: run hooks/test-worktree-git.sh --write and review the diff"
diff <(printf '%s\n' "$RECORDED") "$FIXTURE" | head -20
exit 1
