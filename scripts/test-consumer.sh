#!/usr/bin/env bash
# Exercise Blood's Git dependency resolver on a clean package outside this workspace.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/scratch.sh
work=$(heme_scratch_dir consumer)
trap 'rm -rf -- "$work"' EXIT

# These packages only live for one run. Keep each incremental store beside
# its package so the exit trap removes both, even when a test fails.
enter_consumer() {
  cd "$work/$1" || return 1
  export BLOOD_DB="$work/stores/$1"
}

extract_example() {
  awk -v wanted="$2" '
    /^```blood$/ { block++; next }
    /^```$/ && block == wanted { exit }
    block == wanted { print }
  ' "$1" > "$3"
  test -s "$3"
}

readme="$PWD/README.md"
# Blood rejects whitespace and percent escapes in local Git URLs. Only the
# fixture repository needs a portable path, even when the cache lives elsewhere.
repo="$work/repo"
if [[ $repo == *[!a-zA-Z0-9_./-]* ]]; then
  repo=$(env -u TMPDIR mktemp -d)
  trap 'rm -rf -- "$work" "$repo"' EXIT
fi
mkdir -p "$repo" "$work/app" "$work/sockets"
blood build --release --frozen checks.main -o "$work/checks"
if [[ $# -eq 1 ]]; then
  tar -xzf "$1" --strip-components=1 -C "$repo"
  readme="$repo/README.md"
else
  cp -R heme heme_verify runner "$repo/"
fi
version=$(awk -F '"' '/toolchain:/ {print $2}' workspace.blood)
# The runner finds Heme through the workspace at the fetched repository root.
printf 'Workspace { toolchain: "%s", members: ["heme", "heme_verify", "runner", "runner/net"] }\n' "$version" >"$repo/workspace.blood"
git -C "$repo" init --quiet --initial-branch=main
git -C "$repo" add heme heme_verify runner workspace.blood
git -C "$repo" -c user.name=Fixture -c user.email=fixture@example.invalid commit --quiet -m "Packaged Heme"
revision=$(git -C "$repo" rev-parse HEAD)
cp tests/consumer/*.blood "$work/app/"
semantic="$(dirname "$readme")/docs/semantic.md"
extract_example "$semantic" 2 "$work/app/token_service.blood"
extract_example "$semantic" 3 "$work/app/token_service_tests.blood"
cp tests/sockets/*.blood "$work/sockets/"
enter_consumer app
cat >package.blood <<BLOOD
Package {
    name: "downstream"
    toolchain: "$version"
    entry: "downstream.main"
    caps: [.Stdio]
    deps: [Dep {
        name: "heme"
        source: .Git { url: "$repo", rev: "$revision", path: "heme" }
        caps: [.Stdio]
    }]
}
BLOOD
blood pkg lock
blood pkg fetch --frozen
if grep -Eq 'name: "(heme_verify|verify)"' package.lock; then
  echo "The test-only model checker leaked into a consumer package" >&2
  exit 1
fi
blood check --frozen
blood test --frozen
blood test --frozen --engine vm
blood build --release --frozen downstream.main -o mirror
"$work/checks" mirror ./mirror
# The first package alone can use over a GiB. Only its sources are needed below.
rm -rf -- "$work/stores/app"

# The threaded runner is a second dependency with its own capabilities. The
# application above never granted them. This one does not grant .Net. Local
# URLs need an explicit opt-in because the runner depends on Heme in turn.
mkdir "$work/threaded"
enter_consumer threaded
sed -e 's/namespace downstream/namespace threaded/' -e 's/ needs { std.sys.Stdio } {$/ {/' \
  -e 's/server.serve_stdio() ?? 1u8/provide { std.sys.Host, std.tasks.PoolTasks } { heme_concurrent.serve_stdio(mut server, .{}) ?? 1u8 }/' \
  "$work/app/main.blood" >main.blood
cat >package.blood <<BLOOD
Package {
    name: "threaded"
    toolchain: "$version"
    entry: "threaded.main"
    caps: [.Stdio, .Scheduler, .Tty]
    deps: [
        Dep {
            name: "heme"
            source: .Git { url: "$repo", rev: "$revision", path: "heme" }
            caps: [.Stdio]
        }
        Dep {
            name: "heme_concurrent"
            source: .Git { url: "$repo", rev: "$revision", path: "runner" }
            caps: [.Stdio, .Scheduler, .Tty]
        }
    ]
}
BLOOD
export BLOOD_PKG_ALLOW_LOCAL=1
transport="$(dirname "$readme")/docs/transports.md"
extract_example "$transport" 1 transport_tests.blood
blood pkg lock
blood pkg fetch --frozen
blood check --frozen
blood test --frozen
blood build --release --frozen threaded.main -o mirror
"$work/checks" mirror ./mirror
# Compile the same checked read provider in a portable test and a threaded host.
# Keep this package separate. The README later replaces the threaded entry point.
parallel="$(dirname "$readme")/docs/parallel.md"
mkdir "$work/outline"
sed 's/threaded/outline/g' package.blood > "$work/outline/package.blood"
enter_consumer outline
extract_example "$parallel" 1 main.blood
extract_example "$parallel" 2 main_tests.blood
blood pkg lock
blood pkg fetch --frozen
blood test --frozen
blood test --frozen --engine vm
blood build --release --frozen outline.main -o outline-lsp

# A provider index can be borrowed inline or shared across real workers.
catalog="$(dirname "$readme")/docs/indexed-reads.md"
mkdir "$work/catalog"
sed 's/outline/catalog/g' package.blood > "$work/catalog/package.blood"
enter_consumer catalog
extract_example "$catalog" 1 main.blood
extract_example "$catalog" 2 main_tests.blood
blood pkg lock
blood pkg fetch --frozen
blood test --frozen
blood test --frozen --engine vm
blood build --release --frozen catalog.main -o catalog-lsp

# A host that lends its execution to a thread of its own.
background="$(dirname "$readme")/docs/background-work.md"
mkdir "$work/typos"
sed 's/catalog/typos/g' package.blood > "$work/typos/package.blood"
enter_consumer typos
extract_example "$background" 1 main.blood
extract_example "$background" 2 main_tests.blood
blood pkg lock
blood pkg fetch --frozen
blood lint --frozen
blood test --frozen
blood test --frozen --engine vm
blood build --release --frozen typos.main -o typos-lsp

# The socket transports are a third dependency. Build the entry point from the
# guide and connect to it like an editor, over sockets and over pipes.
enter_consumer sockets
echo 'Package { name: "sockets", entry: "sockets.main", ffi: Ffi {} }' >package.blood
blood pkg add "file://$repo" --name heme --branch main --path heme --caps Stdio
blood pkg add "file://$repo" --name heme_concurrent --branch main --path runner --caps Stdio,Scheduler,Tty
blood pkg add "file://$repo" --name heme_concurrent.net --branch main --path runner/net --caps Stdio,Scheduler,Tty,Net --allow-ffi
extract_example "$transport" 2 "$work/entry"
{ echo 'namespace sockets'; cat "$work/entry"; } >main.blood
blood check --frozen
blood lint --frozen
blood build --release --frozen sockets.main -o server
blood test --frozen
"$work/checks" mirror ./server
unset BLOOD_PKG_ALLOW_LOCAL

# Keep the first-server walkthrough executable even before this revision has
# been published. Replace the public Git URL with the exact source under test.
cd "$work"
blood new greeting
enter_consumer greeting
blood pkg add "file://$repo" --name heme --branch main --path heme --caps Stdio
extract_example "$(dirname "$readme")/docs/verify-provider.md" 3 rebuild_tests.blood
extract_example "$readme" 1 main.blood
extract_example "$readme" 2 main_tests.blood
guide="$(dirname "$readme")/docs/test-client.md"
extract_example "$guide" 1 edit_tests.blood
extract_example "$(dirname "$readme")/docs/dynamic-registration.md" 1 dynamic_tests.blood
extract_example "$(dirname "$readme")/docs/dynamic-registration.md" 3 preview_batch_tests.blood
extract_example "$(dirname "$readme")/docs/dynamic-registration.md" 4 subscription_tests.blood
extract_example "$(dirname "$readme")/docs/diagnostic-set.md" 3 delivery_tests.blood
extract_example "$(dirname "$readme")/docs/provider-design.md" 1 counts_tests.blood
extract_example "$(dirname "$readme")/docs/provider-design.md" 2 numbers_tests.blood
extract_example "$(dirname "$readme")/docs/provider-design.md" 3 glossary_tests.blood
extract_example "$(dirname "$readme")/docs/provider-design.md" 4 cached_token_tests.blood
extract_example "$(dirname "$readme")/docs/provider-design.md" 5 token_coordinates_tests.blood
extract_example "$(dirname "$readme")/docs/markdown.md" 1 source_tests.blood
extract_example "$(dirname "$readme")/docs/markdown.md" 2 expression_tests.blood
extract_example "$(dirname "$readme")/docs/symbols.md" 2 symbol_match_tests.blood
extract_example "$(dirname "$readme")/docs/structure.md" 3 hierarchy_key_tests.blood
assists="$(dirname "$readme")/docs/assists.md"
extract_example "$assists" 1 assist_key_tests.blood
extract_example "$assists" 2 "$work/links.blood"
extract_example "$assists" 3 "$work/call.blood"
cat "$work/links.blood" "$work/call.blood" >> assist_key_tests.blood
extract_example "$(dirname "$readme")/docs/roundtrips.md" 1 preview_tests.blood
extract_example "$(dirname "$readme")/docs/client.md" 5 refresh_tests.blood
extract_example "$(dirname "$readme")/docs/partial-results.md" 1 pages_tests.blood
extract_example "$(dirname "$readme")/docs/partial-results.md" 3 subtype_tests.blood
timeouts="$(dirname "$readme")/docs/editor-timeouts.md"
extract_example "$timeouts" 1 timeout_tests.blood
extract_example "$timeouts" 2 "$work/late.blood"
cat "$work/late.blood" >> timeout_tests.blood
resources="$(dirname "$readme")/docs/resource-edits.md"
extract_example "$resources" 1 resource_tests.blood
extract_example "$resources" 3 "$work/rename.blood"
cat "$work/rename.blood" >> resource_tests.blood
blood check --frozen
# Resolve the method table against the installed dependency as a reader would.
mapfile -t methods < <(awk -F '|' '
  /^\| \[/ {
    gsub(/[,`]/, "", $3)
    n = split($3, names, " ")
    for (i = 1; i <= n; i++) print "heme.TestClient." names[i]
  }
' "$guide")
test "${#methods[@]}" -gt 0
blood show --sig --frozen "${methods[@]}" >/dev/null
blood test --frozen
blood test --frozen --engine vm
blood build --frozen --release greeting.main -o greeting-lsp

# Compile the rest of the walkthrough against the same locked Git package.
# Keep the original declarations and replace main as the guide describes.
for block in 3 4 5 6 7; do
  extract_example "$readme" "$block" "$work/step-$block"
done
sed '/^pub fn main()/,$d' main.blood > "$work/common"
cat "$work/common" "$work/step-3" "$work/step-4" "$work/step-6" > main.blood
cat "$work/step-5" >> main_tests.blood
blood check --frozen
blood test --frozen
blood test --frozen --engine vm

# Only the last entry point needs the separate concurrent runner.
sed -e 's/^namespace greeting$/namespace threaded/' -e '/^pub fn main()/,$d' main.blood > "$work/threaded/main.blood"
cat "$work/step-7" >> "$work/threaded/main.blood"
(enter_consumer threaded && BLOOD_PKG_ALLOW_LOCAL=1 blood check --frozen)

# Enable the same verification helpers as Heme without a runtime dependency.
blood pkg add "file://$repo" --name heme_verify --path heme_verify --branch main --test
for dep in heme_verify verify; do
  if ! sed -n "/name: \"$dep\"/,/^    }/p" package.lock | grep -q 'test_only: true'; then
    echo "$dep must be test-only in a downstream application" >&2
    exit 1
  fi
done
extract_example "$(dirname "$readme")/docs/verify-provider.md" 1 coverage_tests.blood
extract_example "$(dirname "$readme")/docs/verify-provider.md" 2 scenario_tests.blood
blood test --frozen -k 'the hover agrees' -k 'hover reflects'
blood test --frozen --engine vm -k 'the hover agrees' -k 'hover reflects'

# Both sides of the updated navigation API in the migration guide must work
# outside the workspace, including with the published archive.
cd "$work"
blood new migrated
enter_consumer migrated
blood pkg add "file://$repo" --name heme --branch main --path heme --caps Stdio
extract_example "$(dirname "$readme")/docs/migration.md" 1 index.blood
extract_example "$(dirname "$readme")/docs/migration.md" 2 main_tests.blood
blood check --frozen
blood test --frozen
blood test --frozen --engine vm
