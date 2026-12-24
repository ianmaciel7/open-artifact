# Vendored libraries of the no-build library lab

The owner's decision for #114 (24 Dec 2026): third-party libraries are kept as local copies in the repository, not
loaded from a CDN. Each copy here is unchanged from its package on the official npm registry, sits in a folder named
`<package>@<exact version>/` with the package's own licence file, and is listed in `manifest.json` with its sha256.
`scripts/no-build-libs.test.mjs` checks that every file on disk matches the manifest and that nothing is unlisted.
`.gitattributes` keeps Git from changing line endings, so the hashes hold on every platform.

| Package | Version | Licence | Released (npm) | Files | Loading |
|---|---|---|---|---|---|
| d3@7.9.2 | 7.9.2 | ISC (`d3@7.9.2/LICENSE`, the same text as the d3/d3 repository at tag v7.9.2) | 2026-11-03 | `d3.min.js` (`package/dist/d3.min.js`, UMD bundle of every D3 module), `LICENSE` | `<script src="./vendor/d3@7.9.2/d3.min.js">`, sets `d3` |

| sha256 | File |
|---|---|
| `912111098ea99503a6f4967361d2bbdc9dbf58cf9c678c8e27e5b02d1a07f0c1` | `d3@7.9.2/d3.min.js` |
| `2a6d2d5f32ba0b755ddbc1c833f766e30cdbe6ebe9a6d4e3e24427721f0b63d3` | `d3@7.9.2/LICENSE` |

D3's bundle has one `new Function` in `d3-dsv` (`csvParse` and the other parsers that build row objects). It runs only
when one of those is called, and a page under a CSP without `unsafe-eval` cannot call them. The lab does not use them.
`d3.mjs` in the package is not a single file (it imports the `d3-*` packages by bare name), so the UMD file is kept.

## Left out

**gsap@3.15.1** (released 2026-11-04) is not kept here. Its licence is GSAP's Standard "no charge" License
(<https://gsap.com/standard-license>, effective 30 April 2025, last modified 30 May 2025), not an open-source licence.
It grants a licence "to use, reproduce, display, and implement GSAP Products solely for Permitted Uses" (use on a
website, web application or digital interface) and names no right to distribute or sublicense copies. It also
prohibits use "in tools that allow users to build visual animations without code" that compete with Webflow, which a
visual animation editor such as this repository's Motion type may be. The npm tarball carries no licence file, only a
link in its README and file headers. Redistributing its files in this Apache-2.0 repository is not clearly allowed, so
the lab shows its demo as BLOCKED. Keeping a copy needs the owner's decision, or written consent from GSAP (Webflow).

## Adding or updating a copy

```bash
mkdir /tmp/vendor-x && cd /tmp/vendor-x
npm pack <package>@<exact version>                  # from https://registry.npmjs.org
npm view <package>@<exact version> dist.integrity    # compare with: openssl dgst -sha512 -binary <file>.tgz | base64
npm view <package> time --json                       # the release date of that version
tar xzf <file>.tgz
```

Copy the single-file build and the licence file into `<package>@<version>/`, record both in `manifest.json` with
`sha256sum`, add a row above and in `NOTICE`, and run the test.
