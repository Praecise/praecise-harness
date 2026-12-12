# Releasing

A release is a tag `v<version>` that matches `package.json`. The `release` workflow builds that commit, runs the full check, installs the packed tarball into an empty project and imports its entry points, and then publishes with npm provenance. It sends no token: npm trusts this repository's `release.yml` through trusted publishing.

## One-time setup (the package owner, with two-factor authentication on the account)

```sh
npm trust github @praecise/harness --file release.yml --repo Praecise/praecise-harness --allow-publish
```

Needs npm 11.15 or newer, write access to the package, and an account with two-factor authentication; granular tokens that bypass it are not supported. npm does not check the setting when it is saved, so the first publish is the test, and an unused setting expires after two days. Then, in the package's settings on npmjs.com, set Publishing access to "Require two-factor authentication and disallow tokens", and delete any `NPM_TOKEN` secret from this repository.

## Each release

1. Set `version` in `package.json` and move the `Unreleased` entries in `CHANGELOG.md` under that version with its date.
2. Run `npm run check` and `npm run build` and merge.
3. Tag the merge commit `v<version>` and push the tag. The workflow does the rest.
4. Look at the package page on npmjs.com: the version is there and carries the provenance badge.

## Publishing a tag that was never published

Run the `release` workflow from the Actions tab and give it the tag, for example `v1.4.0`. It checks out that tag, so the package is exactly what was tagged.

## What the workflow refuses

A tag that does not match `package.json`, an npm older than 11.5.1, a failing check, or a packed tarball that does not import. A local `npm publish` of this package fails on purpose: the package asks for provenance, which only a CI run can produce.
