#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
CLAUDE_HOME="${HOME}/.claude"

install_symlinks() {
  local src_dir="$1"
  local dst_dir="$2"
  mkdir -p "$dst_dir"
  shopt -s nullglob
  for src in "$src_dir"/*; do
    local name
    name="$(basename "$src")"
    [[ "$name" == ".gitkeep" ]] && continue
    local dst="$dst_dir/$name"
    if [[ -e "$dst" && ! -L "$dst" ]]; then
      echo "REFUSING to overwrite real file: $dst" >&2
      exit 1
    fi
    ln -sfn "$src" "$dst"
    echo "linked $dst -> $src"
  done
  shopt -u nullglob
}

install_symlinks "$REPO_ROOT/agents"    "$CLAUDE_HOME/agents"
install_symlinks "$REPO_ROOT/workflows" "$CLAUDE_HOME/workflows"

echo "Done."
