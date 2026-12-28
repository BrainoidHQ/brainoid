# Upstream

This directory is a copy of `skills/security-audit/` from
https://github.com/cloudflare/security-audit-skill at commit
`ff8913ca900023b4b50b7d0db54fb9c321d7d29f`.

It is under the MIT License (see `LICENSE` in this directory), not under the
AGPL-3.0 license of the rest of this repository.

Differences from upstream:

- `LICENSE` and this file are added.
- `diff-review/build-packet.cjs`: `THREAT_MODEL_SKIP` also skips `.claude/`.
  Without this, the scripts take `THREAT-MODEL.md` of this skill, which
  describes the file format, for the threat model of Brainoid.

In this repository, give the scripts `--scope note`. Without a scope, the audit
also reviews the scripts of this skill. Write all output outside the repository.

Codex finds the skill through `.agents/skills/security-audit/SKILL.md`, a short
file that points to this directory. Do not replace that file with a symbolic
link: `advise.cjs`, `plan-units.cjs`, and `scan-deps.cjs` stop (exit status 11)
when git tracks one.

To update the copy, replace the directory with a newer upstream commit, apply
the differences above again, and change the commit. Read the changes of the
scripts first: an agent runs them on this repository.
