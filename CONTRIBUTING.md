# Contributing to Open Artifacts

Thanks for your interest in Open Artifacts.

**We are no longer accepting external pull requests.** Due to the high volume of pull requests and limited maintainer
bandwidth, we cannot review and merge outside PRs. If you run into a bug, have a feature request, or spot something
wrong, please describe it clearly and [open an issue](https://github.com/openartifactsai/open-artifacts/issues/new/choose)
instead.

What Open Artifacts is and how to install it is in the [README](README.md).

## Opening an issue

Use the [issue forms](https://github.com/openartifactsai/open-artifacts/issues/new/choose) to report a bug or request a feature.
A clear report makes it much faster to diagnose and fix:

- State what happened and what you expected.
- Include the agent app and its version, the artifact type, and clear steps to reproduce.
- For setup or connection problems, include the output of `open-artifacts doctor --harness <name>`.

## Local development

If you want to build, test, or run Open Artifacts from source locally, you need **Node.js 22.18 or later** (`engines` in
`package.json`). Rust is only needed when changing a crate in `crates/` (its output is committed), and Chrome only for
the end-to-end tests.

```bash
npm ci
npm run build
npm run check
```

Run them in this order: some unit tests read what the build wrote, so `npm run check` before a build fails for reasons
unrelated to your changes.

[AGENTS.md](AGENTS.md) lists every command (partial builds, `npm run e2e`, the desktop app) and what lives where. The
references in [`docs/references/`](docs/references/) explain the architecture, the artifact types, and the build.

### Fixing a bug

A bug fix comes with a test that fails without the fix and passes with it; the **Bug fix has a test** check looks for
one. The rule and its one exception are under "Bug fixes" in [AGENTS.md](AGENTS.md).

### See a pull request running

```bash
npm run previews
```

It opens a page on this computer (`http://127.0.0.1:4780/`) that lists the open pull requests: title, what each changes,
its author and its checks. **Abrir prévia** builds one and opens it in the browser, ready to use; the page shows each
step, says why when one fails, and has a button to stop it. There is one preview at a time: opening another closes the
one that is open. Ctrl+C in the terminal closes the page and the preview. `--port <n>` and `--no-open` go after `--`.

A pull request is built with one click only when its branch is in this repository and GitHub says that its author can
write to it (`repos/{owner}/{repo}/collaborators/<author>/permission` answers `admin` or `write`; on a public repository
anybody has `read`). For any other, a fork included, the page warns and asks, and the yes is for that commit only. The
page answers on the loopback address, to its own origin, with a token made for that run.

For one pull request, from the terminal:

```bash
node scripts/preview-pr.mjs <number>
```

It checks the pull request out into `~/.oa-preview/`, installs, builds, serves the example artifacts on localhost and
prints the description's "How to see it" section. It needs `gh` logged in. The first run takes several minutes; later
ones only build, unless the dependencies changed. One preview runs at a time. It runs the pull request's code on your machine, with everything your account can reach (it is not a sandbox), so read the change first; one from a fork is refused without `--allow-fork`. `origin` must be this repository, not your fork. It runs
the local app only, not the hosted site. `--clean` removes the preview checkout and the commits fetched for it, not those of another preview folder. The command cleans and deletes only a checkout it made, inside a folder it created (or found empty) and marked: a folder with other files in it, your home folder or one of your checkouts set in `OA_PREVIEW_DIR` is refused. So is a `checkout` in it that has files but no `.git` file: remove that one by hand. A second run on the same folder is refused while one is building or serving, or while something an install or build started is still running.

### Windows

Check the repository out with LF line endings (`git config core.autocrlf false` before cloning). Some tests compare
generated text with files on disk, and a CRLF checkout fails them.

When your user folder's name has characters outside ASCII (the temporary folder the tests use is under it), run the
tests on Node 24.15 or later: before that, Node's `fs.cpSync` fails on such a path on Windows, and some tests copy
folders with it.

## License

Open Artifacts is licensed under Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)).
