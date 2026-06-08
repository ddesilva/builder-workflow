#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
CLAUDE_HOME="${HOME}/.claude"

remove_owned_symlinks() {
  local dst_dir="$1"
  [[ -d "$dst_dir" ]] || return 0
  shopt -s nullglob
  for dst in "$dst_dir"/*; do
    if [[ -L "$dst" ]]; then
      local target
      target="$(readlink "$dst")"
      if [[ "$target" == "$REPO_ROOT"/* ]]; then
        rm "$dst"
        echo "removed $dst (was -> $target)"
      fi
    fi
  done
  shopt -u nullglob
}

remove_owned_symlinks "$CLAUDE_HOME/agents"
remove_owned_symlinks "$CLAUDE_HOME/workflows"

echo "Done."
