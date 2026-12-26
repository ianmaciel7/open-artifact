# Notes for coding agents

Open Artifacts is an open, local-first platform that lets any coding agent produce live, editable, commentable artifacts
(slides, UI designs, design systems, whiteboards, spreadsheets, data dashboards, docs, and animated films) stored as
plain folders on disk.

> Keep this file concise. Load files in `docs/references/` only when your task touches that area.

## Workspace at a glance

| Path | Role |
| --- | --- |
| `artifact-types/<type>/` | Self-contained type skills (`SKILL.md`, `reference/`, `artifact-type.json`, built `scripts/`). |
| `skills/open-artifacts/` | Unified `/open-artifacts <type>` skill + vendored daemon. |
| `packages/` | Core platform (`daemon`, `shell`, `protocol`, `runtime`, `type-server`, `server-sdk`, `live-store`, `host*`, `harness-kit`, `library-page`, `model-gateway`), 8 type pairs (`<type>-core` + `<type>-editor`), shared UI/canvas/export kits, and `wasm-*` bindings. |
| `crates/` | Rust crates compiled to WebAssembly (`packages/wasm-*/generated/` is committed). |
| `plugins/` | Per-app agent plugins (`claude-code`, `codex`, `cursor`, `copilot`, `antigravity`, `grok`, `zcode`, `devin`, `workbuddy`, `kimi`, `dsh`, `pi`, `omp`, `hermes`, `chatgpt`, `minimax`, a light plugin whose launcher runs the computer's runtime, and `doubao`, a light skill uploaded as a ZIP) and the Orca app plugin (`orca`). |
| `examples/` | Runnable agent-app integrations (`harness-node`, `harness-electron`, `harness-stdio`) and host plugins. |
| `apps/desktop/` | Open Artifacts Desktop (Electron, strict TypeScript): sidebar, tabs of artifacts, the library page as home, bundled runtime, no agent. Own `package.json`; not a workspace, not in `npm test`. |
| `docs/` | Bilingual user & agent guides (`*.md` and `*.zh-CN.md`), `docs/types/`, the integrator guide (`docs/integrating*`, `docs/spec/`), and contributor `docs/references/`. |
| `scripts/` | Build, plugin packaging, WASM, npm staging/publishing, and changelog scripts. |
| `e2e/` | End-to-end tests driving built artifact types via CLI and Chrome DevTools Protocol. |

## Essential commands

```bash
npm run build                  # Build CLI, support.js, all 8 editors, Shell, frame-host, DSH plugin
npm run desktop                # Fresh local Desktop + Vite React/CSS hot updates; rebuild/restart main and runtime on edits (--shared-home: your real library)
node scripts/preview-pr.mjs 12 # See pull request 12 running on localhost (see CONTRIBUTING.md)
npm run previews               # A local page that lists the open pull requests; a click builds and opens a running preview
# Every pull request description carries "## How to see it": the page, the clicks, what should happen.
npm run build -- --only cli    # Partial build: cli|support|editors|types|shell|frame|dsh (sea: single executable, only when asked)
node scripts/build-plugins.mjs # Build unified skill + dist/plugins/<name>/ (the skill also carries vendor/agent-plugins/)
npm run typecheck              # TypeScript check across the workspace
npm test                       # Unit tests (node --test)
npm run check                  # typecheck + unit tests
npm run e2e                    # Full E2E suite (supports: --only <suite>, --no-browser, --concurrency <n>)
npm run test:sea               # Build and test the single executable (official Node 25.5+; not in npm test)
open-artifacts doctor --harness <name> [--session <id>]   # Check a setup; with --session, an app's conformance run
node scripts/build-wasm.mjs    # Only needed when modifying Rust crates in crates/
cd apps/desktop && npm run setup && npm run check   # Desktop app: needs npm run build && node scripts/build-skill.mjs first
cd apps/desktop && npm run package && npm run test:packaged   # Desktop: local ad hoc macOS .app and its checks
cd apps/desktop && npm run package:release      # Developer ID signed, notarized ZIP/DMG; see apps/desktop/RELEASING.md
```

Node.js **22.18+** is required.

Windows CLI model execution also requires the installed .NET Framework 4 compiler. Its per-daemon temporary Job supervisor must fail closed if compilation or containment fails; preserve the real Windows descendant-lifetime tests.

Check and Check (Windows) build on Node 24 for every pull request and push to main. Each OS uses four exhaustive test shards, reports test-file durations in CI logs, optionally balances by reviewed per-OS history, typechecks once, and keeps its original required check name as an aggregate gate requiring all four shards. Linux shard 1 validates the hosted bundle using the same built workspace (audit, dry-run and exact-SHA manifest, no upload/deployment), and can run the manual visual audit. Windows remains in a separate workflow so a slow Windows run does not block Linux. Neither workflow runs full E2E by default. Local `npm run check` is unchanged. See "Tests that also run on Windows" in `docs/references/build-test-release.md`.

## Issues, branches and pull requests (mandatory)

When you take an issue:

1. **Branch from the issue.** `gh issue develop --list N` shows its linked branch: use that one, brought up to date with
   `main`. Once a pull request is open the issue lists that instead of the branch, so look for one too.
   With neither, `gh issue develop N --name issue/N-short-title --base main` creates it.
2. **Say who has it.** Assign the account you work as (`gh issue edit N --add-assignee @me`) and comment on the issue
   which agent took it.
3. **Link the pull request to the issue**: open it from the linked branch, or write `Closes #N` in its description.
   `Refs #N` alone links nothing. Still mention the
   issue in the description (`Refs #N` when the pull request does not finish it): the auto-resolve workflow reads that
   text, not the `issue/N-…` branch name, to see that the issue is taken.
4. **Merging a linked pull request into `main` closes the issue**, with or without a closing keyword. So write a keyword
   only when the pull request finishes the issue, and for one part of an issue open a sub-issue and branch from that.

Post review findings as comments on the pull request before anyone merges it.

Two workflows back this up: `issue-branch.yml` creates `issue/N-…` when the owner, a member or a collaborator opens an
issue (run it by hand with a number for any other one), and the **Linked issue** check (`pr-linked-issue.yml`) fails
their pull requests that are linked to no issue, except those opened before the rule (`RULE_START` in that file).

## Sensitive changes (mandatory)

Some paths decide what gets built, checked and published, who can sign in and see what, or what every agent is told:
`.github/`, `deploy/`, `scripts/`, `Dockerfile`, `.npmrc`, every `package.json`, `package-lock.json`, `Cargo.toml` and
`Cargo.lock`, `packages/host/src/core/auth/` and `authz/` with `crypto.ts`, `page-token.ts` and `app/security.ts`, the
storage migrations (`packages/host/src/core/catalog/schema.ts`, `packages/host-cloudflare/src/d1.ts`), `AGENTS.md`,
`CLAUDE.md`, and any `.wasm` file. The list lives in `.github/workflows/pr-sensitive-review.yml`.

A pull request that changes one of them fails the **Sensitive change reviewed** check until someone else has read it:

1. **The reviewer is not the author.** Another agent app when one is available, otherwise a new session that did not
   write the change, or a person. Never review your own change, and never write the line below for a review that did
   not happen.
2. **Read the sensitive files in full**, not only the description: what the change can now run, publish, read or
   allow, and whether it weakens a check, a test or this rule.
3. **Submit a review on the pull request** (Comment is enough) with a line
   `Sensitive review by <your agent name>: <what you checked>`, findings first. Then add or remove a label so the check
   runs again.
4. **A new commit needs a new review.** The check counts only a review of the latest commit.

Do not merge a pull request while this check fails, whether or not the branch rules require it.

## Working beside other agents

Several agent apps and people work in this repository at the same time, and it is public.

- **Leave other work alone.** Do not push to, rebase or rewrite a branch you did not open, and do not take an issue
  that another agent said it took or that has an open pull request. Several agents work as the same GitHub account, so
  the assignee alone does not say who has an issue: read the comment that names the agent ("Issues, branches and pull
  requests", step 2). `claude/*` branches belong to Claude sessions; an `issue/N-…` branch belongs to the agent named
  on its issue.
- **Keep a handoff on both the issue and pull request.** Record the agent, exact local and remote branch names
  (or remote only), latest commit SHA, push result, checks and next step. Commit and push each change to its branch.
- **Merged is not published.** In this fork a merge into `main` starts the site's build (the "Workers Builds" check).
  Look at that build before you say a change is live, and leave time between merges: one build at a time.
- **Nothing personal in the repository**: no names of people beyond their public GitHub handle, no email addresses, no
  paths from someone's computer, no tokens. That covers code, tests, fixtures, docs, commit messages, issues and
  pull requests.
- **What you learned goes here, not only in your own memory.** Another agent app cannot read your app's memory or
  notes. A rule every agent must follow belongs in this file.

## Working method

- **Plan a large change before you write it.** When a change spans several packages, adds a storage migration or
  changes a protocol, write the plan in the issue or in a draft pull request first: the files, the migration number,
  what will be tested. Other agents read it and stay out of the way. A small change needs no plan.
- **Check your own work before you call it done.** Run the narrowest test that covers the change. For something
  people see, open it and look, or take a screenshot ("Appearance preservation"). Say in the pull request what you
  ran and what it reported, and what you did not check.
- **A mistake teaches the next agent.** When you get something wrong here that a line in this file would have
  prevented, add that one line, with its reason, in the section it belongs to. Keep it short: this file is read in
  every session. The second time the same mistake happens, the line becomes a check and the prose goes ("Bug fixes",
  step 4).

## Bug fixes (mandatory)

Every fixed bug becomes a test, so that it cannot come back unnoticed.

1. **Reproduce it in a test first.** Write the test, run it without the fix and see it fail for the reason in the
   report; then fix, and see it pass. A test that was never red proves nothing.
2. **Test the rule, not the one example.** When the bug is a class of inputs (ordering, encoding, empty or huge
   values, concurrency), assert what must hold for every one of them over many generated inputs, with a printed seed.
3. **Say it in the pull request**: under "How it was tested", name the test and that it failed without the fix.
4. **A mistake that repeats becomes a check.** When a person or an agent makes the same mistake twice, enforce it with
   a test, a type or a workflow check whose message says what to do, and remove the prose that asked for it.

The **Bug fix has a test** check (`pr-fix-has-test.yml`) fails a pull request that fixes a bug (its title says fix, or
it or an issue it closes carries the `bug` label) and changes no test file. Where no test can cover the fix, a line
`No regression test: <why>` in the description passes it, for the reviewer to judge.

## Documentation sync rule (mandatory)

Whenever you **add, remove, or modify** a user-facing or agent-facing feature, you MUST update the corresponding
documentation in the same change—both English (`*.md`) and Simplified Chinese (`*.zh-CN.md`).

| If you change… | Update these docs |
| --- | --- |
| An artifact type's features, commands, format, imports, or exports | `artifact-types/<type>/SKILL.md` (+ `reference/`), `artifact-types/<type>/artifact-type.json`, `docs/types/<type>.md` & `.zh-CN.md`, and `docs/artifact-types.md` & `.zh-CN.md` (plus `README.md` & `README.zh-CN.md` if summary/exports change). |
| Add or remove an artifact type | All of the above, plus `skills/open-artifacts/SKILL.md`, `docs/README.md` & `.zh-CN.md`, `README.md` & `README.zh-CN.md`, `plugins/README.md`, `docs/references/artifact-types.md`, and the type lists in `.github/ISSUE_TEMPLATE/bug.yml` & `feature.yml`. |
| MCP tools, CLI commands, hooks, or comment/wake behavior | `skills/open-artifacts/SKILL.md`, `docs/agent-guide.md` & `.zh-CN.md`, `plugins/README.md`, and `docs/references/architecture.md`. |
| The Harness API, `harness-kit`, the Shell embed protocol, harness profiles, or `examples/harness-*` | `docs/integrating*.md` and `docs/integrating/` (EN & zh-CN), `docs/spec/` (EN & zh-CN), `packages/harness-kit/README.md`, the example's README. |
| Agent app plugins or install steps | `plugins/<app>/README.md`, `plugins/README.md`, `README.md` & `README.zh-CN.md`. |
| The `open-artifacts agents` command (its subcommands, states, drivers, messages, variables) or Desktop's Agent plugins page | `plugins/README.md` (Install and upgrade), the app's `plugins/<app>/README.md`, `docs/agent-guide.md` & `.zh-CN.md`, `docs/settings.md` & `.zh-CN.md`, `README.md` & `README.zh-CN.md`, `docs/references/architecture.md`, `docs/references/build-test-release.md`, `e2e/README.md`. |
| Where new artifacts go, a settings key, `open-artifacts config`, or a shipped profile's `policy.artifacts` | `docs/settings.md` & `.zh-CN.md`, `plugins/README.md` and the app's `plugins/<app>/README.md`, `docs/spec/profile.md` & `.zh-CN.md`, `docs/references/architecture.md`. |
| Self-hosting, remotes, or host plugins | `docs/hosting*.md`, `docs/connecting-agents*.md`, `docs/plugins*.md` (both EN & zh-CN), `packages/host/README.md`. |
| Build scripts, workspace packages, or release workflow | `AGENTS.md`, `docs/references/build-test-release.md`, `docs/references/architecture.md` (and `CONTRIBUTING.md` when local setup or issue guidelines change). |

See [docs/references/docs-maintenance.md](docs/references/docs-maintenance.md) for the full checklist and writing conventions.

## Appearance preservation

Artifacts and their editors keep the look they have unless the owner asks for another one.

- Do not redesign on your own initiative.
- For a change that can affect what people see, compare before and after at the same viewport and theme.
- Keep reduced motion (`prefers-reduced-motion`) working.
- Never replace a reference capture to hide a difference.
- An intentional visual change needs the owner's approval.
- When there is no visual impact, say so.

## Releasing

Every release gets a `CHANGELOG.md` entry written from commit history; the Publish to npm workflow refuses a tag
without one and uses the entry as the GitHub release notes. The same run commits each agent plugin's build to the
repository its app installs it from (`scripts/publish-plugin-repo.mjs --all`: `open-artifacts-claude-code`, `-codex`,
`-copilot`, `-cursor`, `-devin`, `-zcode`, `-hermes`, `-agy`, `-grok`, `-workbuddy`), the Orca plugin to `open-artifacts-orca` and the
skill to `open-artifacts-skills`, and attaches the Doubao Work plugin, `open-artifacts-doubao.zip`, to the GitHub release
(it has no repository). Every release also ships Open Artifacts Desktop at the same version, under its own
`desktop-vx.y.z` tag (step 5): nothing tags it for you, and a release without it leaves the app's updater and the
website's download on the previous Desktop. A release is done when both the Publish to npm and the Desktop release
workflows have passed for `x.y.z`. The website (open-artifacts.ai) is maintained outside this repository and is deployed
separately after a release.

1. Raise the version everywhere it is kept (`@openartifactsai/*` packages, `plugins/dsh`, `plugins/pi`, `plugins/omp`, `plugins/hermes`, every plugin
   manifest including `plugins/orca/orca-plugin.json`, `plugins/doubao/plugin.json`, `plugins/kimi/kimi.plugin.json` and `plugins/minimax/.minimax-plugin/plugin.json`, the marketplaces, and `apps/desktop/package.json` with
   `apps/desktop/package-lock.json` share one version).
2. Run `node scripts/changelog.mjs` to list commits since the last `v*` tag (`node scripts/changelog.mjs <from> <to>`
   for another range).
3. Add a `## [x.y.z] - YYYY-MM-DD` section at the top of `CHANGELOG.md` (one-line summary, then `### Added`,
   `### Changed`, `### Fixed`, and `### Removed` when needed), plus the compare link at the bottom. From 0.14.0, a
   release that changes what integrators see (the Harness API, Shell and wake messages, `harness-kit`, shipped harness
   profiles, the stdio bridge) also needs `### Integrators`; `--check` names the files.
4. Check it with `node scripts/changelog.mjs --check x.y.z` (a shallow clone skips the Integrators rule with a
   warning; the publish workflow fetches full history, so it checks it), commit and push to the release branch.
   Merge the pull request into `main` after required reviews and checks pass.
5. Fetch `origin/main`, check out the verified release commit on it, and tag it twice,
   `vx.y.z` and `desktop-vx.y.z`, and push both tags together:
   `git tag vx.y.z && git tag desktop-vx.y.z && git push origin vx.y.z desktop-vx.y.z`. The first starts Publish to npm,
   the second Desktop release (macOS and Windows; it refuses a commit that is not on `origin/main`, so merge before
   tagging). Then confirm both, and do not call the release done before:
   `gh run list --workflow publish-npm.yml -L 1` and `gh run list --workflow desktop-release.yml -L 1` show `success` for
   the two tags, and `gh release view desktop-vx.y.z` lists the DMG and the `-win32-x64-setup.exe`. When Desktop release
   fails, fix it and run its publish again (`apps/desktop/RELEASING.md`, Publish); a Desktop release skipped by mistake
   is published later from its existing tag with `gh workflow run desktop-release.yml --ref main -f mode=publish -f
   tag=desktop-vx.y.z`.

Desktop's package and lockfile share the runtime version. Its `desktop-vx.y.z` tag (step 5) triggers
`.github/workflows/desktop-release.yml`: the macOS build (Developer ID signing, notarization, native checks) and the
Windows x64 build (Squirrel installer and portable ZIP, unsigned, native checks), published together as immutable
GitHub assets. Release packaging also generates `open-artifacts-updates-darwin-arm64.json` from the signed ZIP for the
desktop updater, plus the files Open Artifact 0.19.x apps update from (`desktop-updates-darwin-arm64.json`, the ZIP
under its old name). Use `mode=validate` before the first release; secrets live in `macos-release`. See
`apps/desktop/RELEASING.md` (EN / zh-CN).

## Progressive-loading references

Read these only when relevant to your task:

- [docs/references/architecture.md](docs/references/architecture.md) — Platform architecture, package responsibilities, MCP & wake flow, hosting, WASM crates.
- [docs/references/artifact-types.md](docs/references/artifact-types.md) — Storage models, `artifact-type.json`, editor/core split, adding or modifying a type.
- [docs/references/build-test-release.md](docs/references/build-test-release.md) — Build pipeline details, WASM & plugin builds, testing, npm publishing & release checks.
- [docs/references/docs-maintenance.md](docs/references/docs-maintenance.md) — Full documentation inventory, sync rules, bilingual parity, and style guide.
- [docs/references/mcp-action-matrix.md](docs/references/mcp-action-matrix.md) — Generated: agent tools and actions, local against hosted (`node scripts/build-action-matrix.mjs`).
- [docs/references/design-system-evidence.md](docs/references/design-system-evidence.md) — Versioned, source-linked matrix of Claude's native Design System against this type (#55, #106); its format is tested.
- [docs/references/export-matrix.md](docs/references/export-matrix.md) — Each type's Export tab against its declared `exports` and Claude's documented exports (#135); checked against the editors' code.
- [docs/references/collaboration-matrix.md](docs/references/collaboration-matrix.md) — Comments, version history view and restore for each type, against Claude's documented behavior (#135); checked against the code.
- [docs/references/account-conversations.md](docs/references/account-conversations.md) — Conversations tied to no artifact (#137): their storage in the host's database, the owner's routes, the roster, the next slices.
- [docs/references/editor-typography-audit.md](docs/references/editor-typography-audit.md) — Editor typography inventory; its chrome table is generated (`node scripts/editor-typography.mjs --write`) and tested.
- [docs/references/fork-backlog.md](docs/references/fork-backlog.md) — Historical: this fork's backlog table from when Issues were disabled. Issues are the source of truth now; check an item there before acting on it.
- [docs/README.md](docs/README.md) — User & agent documentation index (EN / zh-CN).
