---
name: code-review
description: Performs a read-only final code review of git changes against a base branch (default origin/main...HEAD) to catch bugs, edge cases, security flaws, and regressions before merging.
---

# Final Code Review

## Goal

Audit the current branch (and any uncommitted working-tree edits) against the base branch (`origin/main...HEAD` unless the user specifies another target) and produce a high-signal, read-only review Artifact without altering repository files.

## Strict Constraints

- **DO NOT** edit, create, or delete any tracked or untracked source files.
- **DO NOT** run git commands that mutate history or working tree state (`git checkout`, `git reset`, `git commit`, etc.).
- **DO NOT** run auto-fixing or formatting commands (e.g., `pnpm format`, `--fix`); run check-only verification commands only.
- **DO NOT** report style nitpicks, formatting preferences, or speculative issues without a concrete failure path.

## Review Workflow

0. **Fresh-Eyes Check (Same-Session Bias)**
   - If reviewing changes authored earlier in the current conversation, delegate the diff audit to a fresh read-only `research` subagent so the review starts without prior implementation assumptions, then synthesize its verified findings into the Review Artifact.

1. **Scope the Diff**
   - Resolve the base ref first rather than assuming `origin/main` exists in every checkout: use the user-specified base ref if given, otherwise check `git rev-parse --verify origin/main`, falling back to `main` (or `HEAD~1` if neither branch ref exists).
   - Run `git status -s` and `git diff --stat <base>...HEAD`.
   - Run `git diff <base>...HEAD` to inspect all committed hunks.
   - If `git status -s` shows staged, unstaged, or untracked changes, also inspect `git diff`, `git diff --cached`, and any untracked files so pre-commit reviews cover the full change set.

2. **Expand Surrounding Context**
   - For every modified file, read the **entire file**—not just the changed lines—so you understand local invariants, types, and cleanup paths.
   - Locate and read direct callers, shared interfaces/schemas, and existing tests for modified functions or endpoints.
   - Read the root `AGENTS.md` and any nested `AGENTS.md` in modified packages to check project-specific invariants (architecture boundaries, compiler/runtime rules, resource lifetimes, cache versioning, and documentation sync).

3. **Run Read-Only Verification (If Available)**
   - Run the project's non-mutating check commands (e.g., `ci:format`, linter, type-check, boundary-check, unit tests — never auto-fixers) to catch build, lint, or test regressions.

4. **Deep-Dive Audit & Challenge**
   - Investigate the changes across four lenses:
     - **Correctness & Logic:** Off-by-one errors, inverted conditions, missing `await`s, null/undefined handling, and wrong assumptions.
     - **State & Concurrency:** Race conditions, stale closures, leaked resources/listeners, and partial-failure rollback gaps.
     - **Regressions & Contracts:** Breaking API/schema changes, altered return types, and unhandled backward-compatibility cases.
     - **Security & Data Integrity:** Unvalidated inputs, auth/permission bypasses, injection vectors, and secret exposure.
   - **Self-Challenge:** Before keeping a finding, trace the actual code path to verify it is reachable and not already guarded upstream. Discard false positives.

## Output Format

Write the findings into a structured **Review Artifact** using this exact layout:

### Summary

- **Target:** `<git range>` (note if uncommitted working-tree changes were included)
- **Verdict:** `Ready to merge` | `Needs fixes` | `Blocked`
- **Overview:** 2–3 sentences on what changed and overall risk level.

### Findings

Group findings under **Blocker**, **Major**, and **Minor**. Omit empty sections. For each issue, use:

- **`[Severity]` Title** — `path/to/file.ext:LINE`
  - **Failure scenario:** Concrete input, state, or sequence of events that triggers the bug.
  - **Evidence:** Brief explanation referencing the exact code path.
  - **Suggested fix:** Minimal code snippet or clear description of the fix.

If no genuine bugs, edge cases, or regressions are found, state that explicitly and note any areas with light test coverage.
