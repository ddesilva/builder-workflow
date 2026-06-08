#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )/.." && pwd )"
cd "$REPO_ROOT"

ok=0
fail=0

check_workflow_syntax() {
  local f="$1"
  if node --check "$f" 2>/dev/null; then
    echo "OK  syntax: $f"
    ok=$((ok+1))
  else
    echo "FAIL syntax: $f"
    node --check "$f" || true
    fail=$((fail+1))
  fi
}

check_agent_frontmatter() {
  local f="$1"
  # First line must be ---, then YAML, then ---
  if ! head -n 1 "$f" | grep -q "^---$"; then
    echo "FAIL frontmatter (missing leading ---): $f"
    fail=$((fail+1)); return
  fi
  if ! awk 'NR>1 && /^---$/{print NR; exit}' "$f" | grep -q .; then
    echo "FAIL frontmatter (missing closing ---): $f"
    fail=$((fail+1)); return
  fi
  if ! grep -q "^name:" "$f"; then
    echo "FAIL frontmatter (missing name:): $f"
    fail=$((fail+1)); return
  fi
  if ! grep -q "^description:" "$f"; then
    echo "FAIL frontmatter (missing description:): $f"
    fail=$((fail+1)); return
  fi
  echo "OK  agent: $f"
  ok=$((ok+1))
}

shopt -s nullglob
for f in workflows/*.js; do check_workflow_syntax "$f"; done
for f in agents/builder-*.md;  do check_agent_frontmatter "$f"; done
shopt -u nullglob

echo "---"
echo "$ok ok / $fail fail"
[[ $fail -eq 0 ]]
