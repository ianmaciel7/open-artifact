# Optional visual audit for Design exports

Serve **trusted standalone artboards** (including their exported support files) on an HTTP server bound only to loopback. Use synthetic data. This does not connect to a signed-in browser or run against a deployed site. Use the same Chrome build and fonts to capture a candidate and its approved reference.

```json
{
  "origin": "http://127.0.0.1:8000",
  "boards": [{
    "id": "overview",
    "path": "/Overview.dc.html",
    "ready": "main",
    "viewports": [{"width": 1280, "height": 800}, {"width": 390, "height": 844}],
    "visible": ["#primary-action"],
    "disjoint": [["#primary-action", "#next-action"]]
  }]
}
```

```bash
node e2e/visual-audit.mjs manifest.json ./candidate ./approved
```

The output directory must be new. Omit the approved directory to capture a first set of screenshots for human review. With approved PNGs of matching filenames, the auditor counts differing pixels and writes a diff for each change. It never modifies approved PNGs. Each board and viewport gets a result in `audit.json`; nonzero status indicates findings or a failed run. Reports and PNGs stay local unless you publish them yourself.

The layout check reports excess horizontal scroll and checks **only the provided selectors** for clipping or unintended overlap. Select controls expected to be fully visible in the initial viewport; intentional scrolling, overlays, and overlap are not defects by themselves. This is a Chromium snapshot of the exported state in light mode, at DPR 1 and with reduced motion requested. It does not certify accessibility, all states, other browsers, or hosted behavior. The runner gives Chrome a fresh profile; it is not a network sandbox for untrusted files.

Run its regression tests with `npm run e2e -- --only visual-audit` (a working Chrome is required for the rendered test). See [中文版](visual-audit.zh-CN.md).

Build first with `npm run build` in a fresh checkout. Besides standalone exports, the suite opens a synthetic Design in the real local editor as a smoke test. This does not add an audit command to the editor or test a deployed preview.

On GitHub, use **Check → Run workflow → visual_audit** to run the suite with Chrome. Regular pull-request and push checks do not run it.
