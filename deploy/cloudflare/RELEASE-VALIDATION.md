# Hosted release validation

This runbook supplements the existing Cloudflare deployment. It does not change infrastructure or grant deployment access.

## Preflight

- Validate the exact candidate commit. Run the Hosted release validation workflow on the pull request, check both npm audit jobs, and inspect Linux and Windows test logs for failures and skips.
- The Cloudflare test dependencies must be installed before the workspace test suite, otherwise the local D1 catalog integration is skipped. Chrome must be available for rendering/printing tests. Windows-specific tests require a Windows runner. The plugin-assembly skip requires its own documented build prerequisites; do not treat skipped tests as passed.
- Investigate advisory dependency chains separately for the workspace and the standalone deploy/cloudflare package. Apply minimal compatible patches and regenerate lockfiles with npm. Do not use npm audit fix --force, or skip or weaken tests, to obtain a green build.

## Automatic publication

Workers Builds runs `deploy-existing.mjs` on each push to the production branch. The script can activate a validated commit without a manual dashboard approval. It:

1. Reads the version that is live when it starts. It refuses while a gradual or split deployment is running.
2. Checks the existing bindings (D1, Durable Objects, secrets, origins) and refuses if they differ.
3. Waits for successful Linux and Windows push workflows on the exact main commit. Pull request jobs, other commits and skipped jobs do not satisfy this gate. The gate only reads. Each workflow leaves a marker once it passed, `refs/release-checks/linux/<sha>` or `refs/release-checks/windows/<sha>`, and the gate reads both with `git ls-remote`. The public GitHub API is a second source: its complete answer for both workflows also passes, and a failed or cancelled run it reports stops the release at once. When the API observes an absent or pending run, markers alone are not accepted even if a later API request fails (for example with 403); the gate waits until the API confirms both workflows succeeded. Markers serve as a fallback only when the API never read absence or pending (in which case a marker only proves the commit passed once, not the latest rerun). A marker on another commit stops activation immediately. A missing marker, or a source that cannot be read (403, 429, 5xx, a network error, a timeout), is never a pass: the gate asks again until 17.5 minutes after the build's checkout, because Cloudflare ends a build at 20 minutes and publishing needs the rest (making one final API check at the deadline unless GitHub requested a longer wait). Then activation stops, and the error names what is missing or unconfirmed. On success the log says `Required Linux and Windows push checks passed for <sha> (read from: release markers).` (or `GitHub API`).
4. Ensures Worker subdomain routing keeps `workers.dev` enabled with version/preview URLs disabled (`enabled: true, previews_enabled: false`). `wrangler versions upload`/`deploy` does not update subdomain routing, so when upgrading from an older deployment with `previews_enabled: true` the script calls `POST /accounts/{account_id}/workers/scripts/{script_name}/subdomain` with `{"enabled":true,"previews_enabled":false}` after push checks pass and before uploading a version. If the deploy token cannot update that setting (or if `workers.dev` is disabled), activation stops before upload; disable Preview/version URLs in Cloudflare (**Worker > Settings > Domains & Routes**) or via that API call and re-run.
5. Runs a dry run, uploads the version, checks that the upload kept every binding, verifies subdomain routing again, and refuses if another version went live meanwhile.
6. Activates the version at 100%, verifies subdomain routing after activation, and logs the commit and the version it replaced.

Workers Builds sets `CI=true` and has no browser. If the production command runs `npm test` before this script, a test that fails without Chrome whenever `CI` is set stops every release before the gate: let such a test skip when `WORKERS_CI` is set. GitHub's runs of the same commit, which the gate requires, still run it.

The optional fifth argument is a legacy compatibility input, not an approval gate. The final deployed-version read reduces the chance of overlap but is not an atomic lock; keep releases serialized and do not run manual and automated activations at the same time.

After a release, verify the active version and commit against the build log, and validate the authenticated library UI. To undo a bad release, roll back to the previous version (the build log names it) from the Worker's Deployments view or with `wrangler rollback`.

The validation workflow uses standard hosted GitHub runners without Cloudflare secrets or production access. It never publishes a Worker.

## Browser acceptance (owner account)

Use disposable static Pages. In the library, check that Duplicate appears only on supported owned Pages, is distinct from Copy link, and can target the root and a private nested folder. Verify default title, custom title, loading/cancel/error states, a successful duplicate, repeated requests, file integrity, unchanged source, and absence of copied comments/history/runtime state/permissions. Exercise desktop and mobile viewport widths. Remove only disposable test artifacts after acceptance; retain original artifacts and their intended template copies.

Record the deployed version, commit, workflow runs, remaining skip reasons, security audit findings, and browser evidence. A successful deployment alone does not imply visual acceptance.

## Windows process containment

The CLI's `endGroup` contract applies to POSIX process groups. Windows runs each CLI round under a short-lived supervisor in a non-breakaway Job Object with `KILL_ON_JOB_CLOSE`. The supervisor joins the Job before creating the command; descendants inherit containment at creation, and the non-inherited Job handle closes when the supervisor exits. Natural command exit, cancellation, timeout and abrupt daemon termination end the descendants. Cancellation uses Node's live child handle rather than a later PID lookup. The supervisor watches an opened daemon process handle; it never kills the daemon or unrelated processes.

Windows requires the installed .NET Framework 4 compiler (`%SystemRoot%/Microsoft.NET/Framework64/v4.0.30319/csc.exe`). The embedded supervisor is compiled once per daemon into a fresh temporary directory. Compilation or Job setup failure refuses the command; there is no uncontained fallback. Record the real Windows lifecycle test results, including detached descendants, daemon death, argument/stream fidelity and an unrelated process remaining alive. The separate POSIX process-group assertion remains POSIX-only.
