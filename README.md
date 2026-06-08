# builder-orchestrator

A Claude Code orchestrator agent that helps you build websites and apps by dispatching specialized subagents through a deterministic Workflow.

See `docs/superpowers/specs/2026-06-08-builder-orchestrator-design.md` for the full design.

Setup, usage, and tuning docs land in Task 21.

## Quick install verification

Run after each `install.sh` to be sure:

```bash
./scripts/uninstall.sh
./scripts/install.sh
ls -la ~/.claude/agents/builder-*.md ~/.claude/workflows/builder.js
```
