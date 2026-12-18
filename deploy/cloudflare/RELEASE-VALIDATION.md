# Hosted release validation

This runbook supplements the existing Cloudflare deployment. It does not change infrastructure or grant deployment access.

## Preflight

- Validate the exact candidate commit. Run the Hosted release validation workflow on the pull request, check both npm audit jobs, and inspect Linux and Windows test logs for failures and skips.
- The Cloudflare test dependencies must be installed before the workspace test suite, otherwise the local D1 catalog integration is skipped. Chrome must be available for rendering/printing tests. Windows-specific tests require a Windows runner. The plugin-assembly skip requires its own documented build prerequisites; do not treat skipped tests as passed.
- Investigate advisory dependency chains separately for the workspace and the standalone deploy/cloudflare package. Apply minimal compatible patches and regenerate lockfiles with npm. Do not use npm audit fix --force, or skip or weaken tests, to obtain a green build.

## Automatic publication

Workers Builds runs `deploy-existing.mjs` on each push to the production branch. The script publishes the commit by itself, with no approval step in the dashboard. It:

1. Reads the version that is live when it starts. It refuses while a gradual or split deployment is running.
2. Checks the existing bindings (D1, Durable Objects, secrets, origins) and refuses if they differ.
3. Waits for the repository's GitHub Actions checks to pass, for the pull request the commit was merged from or, for a direct push, for the commit itself. It waits at most 12 minutes, reads the public GitHub API without a token, and refuses on any failed, cancelled or timed-out check.
4. Runs a dry run, uploads the version, checks that the upload kept every binding, and refuses if another version went live meanwhile.
5. Activates the version at 100% and logs the commit and the version it replaced.

The fifth argument of the build command, which used to pin the approved predecessor version, is optional and no longer blocks a release; existing build settings that still pass a version ID keep working. This drops the manual approval boundary on purpose: anything merged to the production branch with passing tests goes live. To go back to a manual release, stop builds of the production branch in the Worker's Builds settings, or revert this change.

After a release, verify the active version and commit against the build log, and validate the authenticated library UI. To undo a bad release, roll back to the previous version (the build log names it) from the Worker's Deployments view or with `wrangler rollback`.

The validation workflow uses standard hosted GitHub runners without Cloudflare secrets or production access. It never publishes a Worker.

## Browser acceptance (owner account)

Use disposable static Pages. In the library, check that Duplicate appears only on supported owned Pages, is distinct from Copy link, and can target the root and a private nested folder. Verify default title, custom title, loading/cancel/error states, a successful duplicate, repeated requests, file integrity, unchanged source, and absence of copied comments/history/runtime state/permissions. Exercise desktop and mobile viewport widths. Remove only disposable test artifacts after acceptance; retain original artifacts and their intended template copies.

Record the deployed version, commit, workflow runs, remaining skip reasons, security audit findings, and browser evidence. A successful deployment alone does not imply visual acceptance.

## Windows process containment

The CLI's `endGroup` contract applies to POSIX process groups. Windows runs each CLI round under a short-lived supervisor in a non-breakaway Job Object with `KILL_ON_JOB_CLOSE`. The supervisor joins the Job before creating the command; descendants inherit containment at creation, and the non-inherited Job handle closes when the supervisor exits. Natural command exit, cancellation, timeout and abrupt daemon termination end the descendants. Cancellation uses Node's live child handle rather than a later PID lookup. The supervisor watches an opened daemon process handle; it never kills the daemon or unrelated processes.

Windows requires the installed .NET Framework 4 compiler (`%SystemRoot%/Microsoft.NET/Framework64/v4.0.30319/csc.exe`). The embedded supervisor is compiled once per daemon into a fresh temporary directory. Compilation or Job setup failure refuses the command; there is no uncontained fallback. Record the real Windows lifecycle test results, including detached descendants, daemon death, argument/stream fidelity and an unrelated process remaining alive. The separate POSIX process-group assertion remains POSIX-only.
