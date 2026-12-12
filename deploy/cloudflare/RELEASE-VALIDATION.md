# Hosted release validation

This runbook supplements the existing guarded Cloudflare deployment. It does not change infrastructure or grant deployment access.

## Preflight

- Validate the exact candidate commit. Run the Hosted release validation workflow on the pull request, check both npm audit jobs, and inspect Linux and Windows test logs for failures and skips.
- The Cloudflare test dependencies must be installed before the workspace test suite, otherwise the local D1 catalog integration is skipped. Chrome must be available for rendering/printing tests. Windows-specific tests require a Windows runner. The plugin-assembly skip requires its own documented build prerequisites; do not treat skipped tests as passed.
- Investigate advisory dependency chains separately for the workspace and the standalone deploy/cloudflare package. Apply minimal compatible patches and regenerate lockfiles with npm. Do not use npm audit fix --force or change the deployment guard to obtain a green build.

## Approval and publication

1. Review the candidate commit, test results, and advisories.
2. In the existing Worker's Deployments view, verify the approved current version has 100% of traffic and no other publication is running.
3. In the existing Workers Builds configuration, set only the EXPECTED_ACTIVE_VERSION argument of deploy-existing.mjs to that reviewed version ID. Preserve every other parameter.
4. Start the approved build. The script must continue to reject unexpected production changes before uploading and before activating the new version, and check the existing bindings.
5. Verify the active version and commit against the successful build. Validate the authenticated library UI before marking the release accepted.
6. Record the newly active version as the baseline for the next explicit approval. Do not automatically accept whichever version is currently active: that would remove the approval boundary.

The validation workflow uses standard hosted GitHub runners without Cloudflare secrets or production access. It never publishes a Worker. Future automation should obtain an explicit approval tied to the candidate commit and approved predecessor version, serialize deployments, and verify activation; it must not replace the pinned predecessor with an unreviewed live value.

## Browser acceptance (owner account)

Use disposable static Pages. In the library, check that Duplicate appears only on supported owned Pages, is distinct from Copy link, and can target the root and a private nested folder. Verify default title, custom title, loading/cancel/error states, a successful duplicate, repeated requests, file integrity, unchanged source, and absence of copied comments/history/runtime state/permissions. Exercise desktop and mobile viewport widths. Remove only disposable test artifacts after acceptance; retain original artifacts and their intended template copies.

Record the deployed version, commit, workflow runs, remaining skip reasons, security audit findings, and browser evidence. A successful deployment alone does not imply visual acceptance.

## Windows process containment

The CLI's `endGroup` contract applies to POSIX process groups. Windows runs each CLI round under a short-lived supervisor in a non-breakaway Job Object with `KILL_ON_JOB_CLOSE`. The supervisor joins the Job before creating the command; descendants inherit containment at creation, and the non-inherited Job handle closes when the supervisor exits. Natural command exit, cancellation, timeout and abrupt daemon termination end the descendants. Cancellation uses Node's live child handle rather than a later PID lookup. The supervisor watches an opened daemon process handle; it never kills the daemon or unrelated processes.

Windows requires the installed .NET Framework 4 compiler (`%SystemRoot%/Microsoft.NET/Framework64/v4.0.30319/csc.exe`). The embedded supervisor is compiled once per daemon into a fresh temporary directory. Compilation or Job setup failure refuses the command; there is no uncontained fallback. Record the real Windows lifecycle test results, including detached descendants, daemon death, argument/stream fidelity and an unrelated process remaining alive. The separate POSIX process-group assertion remains POSIX-only.
