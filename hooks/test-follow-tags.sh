#!/usr/bin/env bash
set -u
HOOKS_DIR="$(cd "$(dirname "$0")" && pwd)"
MODULE="$HOOKS_DIR/mods/follow-tags.ts"
PASS=0
FAIL=0

check() { if [ "$2" = "$3" ]; then PASS=$((PASS + 1)); echo "  ✅ $1"; else FAIL=$((FAIL + 1)); echo "  ❌ $1 (expected '$3', got '$2')"; fi; }

command -v node >/dev/null 2>&1 || { echo "FAIL: node is not on PATH, so the follow-tags module cannot be tested"; exit 1; }

SANDBOX="$(cd -P "$(mktemp -d "${TMPDIR:-/tmp}/follow-tags.XXXXXX")" && pwd -P)"
trap 'rm -rf "$SANDBOX"' EXIT
unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid

WORK="$SANDBOX/work"
git init -q --bare "$SANDBOX/remote.git"
git init -q -b main "$WORK"
git -C "$WORK" config push.followTags true
git -C "$WORK" remote add origin "$SANDBOX/remote.git"
git -C "$WORK" commit -q --allow-empty -m base
git -C "$WORK" tag -a held -m held
git -C "$WORK" push -q origin refs/heads/main:refs/heads/main refs/tags/held:refs/tags/held 2>/dev/null

tags_of() {
  MODULE="$MODULE" DIR="$WORK" BRANCHES="$*" node --no-warnings --input-type=module -e '
    const { dryRunArgvOf, followedTagsOf } = await import(`file://${process.env.MODULE}`)
    const { spawnSync } = await import("node:child_process")
    const specs = process.env.BRANCHES.split(" ").map(branch => `refs/heads/${branch}:refs/heads/${branch}`)
    const [command, ...args] = dryRunArgvOf(process.env.DIR, "origin", specs)
    const ran = spawnSync(command, args, { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } })
    process.stdout.write(`${ran.status} ${JSON.stringify(followedTagsOf(ran.stdout, specs) ?? null)}`)
  '
}

branch_from_main() {
  git -C "$WORK" checkout -q -b "$1" main
  git -C "$WORK" commit -q --allow-empty -m "$1"
}

echo "real git output, read by followedTagsOf through the dry-run argv the gate runs:"
branch_from_main annotated
git -C "$WORK" tag -a v1.0.0 -m v1.0.0
check "an annotated tag on a pushed commit is found" "$(tags_of annotated)" '0 ["v1.0.0"]'

branch_from_main plain
check "a push with no tag finds none" "$(tags_of plain)" '0 []'

branch_from_main light
git -C "$WORK" tag v-light
check "a lightweight tag on a pushed commit finds none" "$(tags_of light)" '0 []'

check "a push of two branches finds the tag on either of them" "$(tags_of plain annotated)" '0 ["v1.0.0"]'

check "an annotated tag the remote already has finds none, on a push of main" "$(git -C "$WORK" checkout -q main && tags_of main)" '0 []'

git -C "$WORK" commit -q --allow-empty -m next
check "an annotated tag the remote already has finds none, on a fast-forward of main" "$(tags_of main)" '0 []'

check "output with no ref line for the pushed branch recognises nothing" "$(MODULE="$MODULE" node --no-warnings --input-type=module -e '
  const { followedTagsOf } = await import(`file://${process.env.MODULE}`)
  process.stdout.write(JSON.stringify(followedTagsOf("Everything up-to-date\n", ["refs/heads/main:refs/heads/main"]) ?? null))
')" 'null'

check "output that lacks one of the pushed branches recognises nothing" "$(MODULE="$MODULE" node --no-warnings --input-type=module -e '
  const { followedTagsOf } = await import(`file://${process.env.MODULE}`)
  const out = "To x\n*\trefs/heads/a:refs/heads/a\t[new branch]\nDone\n"
  process.stdout.write(JSON.stringify(followedTagsOf(out, ["refs/heads/a:refs/heads/a", "refs/heads/b:refs/heads/b"]) ?? null))
')" 'null'

git -C "$WORK" checkout -q annotated
git -C "$WORK" remote set-url origin "$SANDBOX/missing.git"
check "a dry run to a remote that cannot be read exits non-zero" "$(tags_of annotated | cut -d' ' -f1)" '128'

echo "real git: a submodule push follows its own tags, whatever the top-level push says:"
SUPER="$SANDBOX/super"
git init -q --bare -b main "$SANDBOX/sub-remote.git"
git init -q --bare -b main "$SANDBOX/super-remote.git"
git init -q -b main "$SANDBOX/sub-seed"
git -C "$SANDBOX/sub-seed" commit -q --allow-empty -m base
git -C "$SANDBOX/sub-seed" push -q "$SANDBOX/sub-remote.git" main
git init -q -b main "$SUPER"
git -C "$SUPER" remote add origin "$SANDBOX/super-remote.git"
export GIT_ALLOW_PROTOCOL=file
git -C "$SUPER" -c protocol.file.allow=always submodule add -q "$SANDBOX/sub-remote.git" sub 2>/dev/null
git -C "$SUPER" commit -q -m add-sub
git -C "$SUPER" push -q origin main 2>/dev/null
git -C "$SUPER/sub" checkout -q main 2>/dev/null || git -C "$SUPER/sub" checkout -q -b main origin/main
git -C "$SUPER/sub" commit -q --allow-empty -m next
git -C "$SUPER/sub" tag -a sub-tag -m sub-tag
git -C "$SUPER/sub" config push.followTags true
git -C "$SUPER" add sub
git -C "$SUPER" commit -q -m bump
git -C "$SUPER" push -q --no-follow-tags --recurse-submodules=on-demand origin main 2>/dev/null
check "--no-follow-tags on the top push does not stop a submodule push from sending its annotated tag" "$(git -C "$SANDBOX/sub-remote.git" tag -l)" 'sub-tag'

echo "real git: a mirror remote and a named branch push nothing:"
git init -q --bare -b main "$SANDBOX/mirror-remote.git"
git -C "$WORK" remote add mirrored "$SANDBOX/mirror-remote.git"
git -C "$WORK" config remote.mirrored.mirror true
git -C "$WORK" push mirrored annotated >/dev/null 2>&1
check "git refuses a named branch to a mirror remote" "$?" '128'
check "the mirror remote holds no ref, so no tag went out" "$(git -C "$SANDBOX/mirror-remote.git" for-each-ref --format='%(refname)')" ''

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
