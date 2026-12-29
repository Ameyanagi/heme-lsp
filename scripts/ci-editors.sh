#!/usr/bin/env bash
# Pinned Linux x86-64 editor binaries for the ephemeral GitHub runner.
set -euo pipefail
cd "${RUNNER_TEMP:?This script needs a GitHub Actions runner directory}"
download_editor() {
  local name=$1 url=$2 digest=$3
  mkdir -p "$name"
  curl --proto '=https' --proto-redir '=https' --fail --silent --show-error \
    --location --retry 3 --max-time 240 --output "$name.tar.gz" "$url"
  printf '%s  %s.tar.gz\n' "$digest" "$name" | sha256sum --check
  tar -xzf "$name.tar.gz" --strip-components=1 -C "$name"
}

download_editor neovim \
  https://github.com/neovim/neovim/releases/download/v0.11.6/nvim-linux-x86_64.tar.gz \
  2fc90b962327f73a78afbfb8203fd19db8db9cdf4ee5e2bef84704339add89cc
download_editor vscode \
  https://update.code.visualstudio.com/1.151.1/linux-x64/stable \
  c1deb877948ed2fc6245ed022871e965c75111387ca7a379006008d5386e8255
printf 'NVIM_BIN=%s/neovim/bin/nvim\nVSCODE_BIN=%s/vscode/code\n' "$PWD" "$PWD" >> "$GITHUB_ENV"
