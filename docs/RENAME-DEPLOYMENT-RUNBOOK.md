# Liquid Globe release and deployment

1. Validate root CI, package installation on Node 20/26, React browser and baseline suites, and the GitHub Pages artifact. Do not publish until checks pass.
2. Confirm npm name availability via `npm view liquid-globe --registry=https://registry.npmjs.org`. Only a confirmed absence or existing authorized ownership permits publication. Verify access, 2FA and publishing credentials; do not assume a network failure means availability.
3. Merge the source PR. Rename the existing GitHub repository in Settings to `vizhub-studio/liquid-globe`; do not create a replacement repository. Update local git remotes and external links.
4. Run the Pages workflow. Its default base path derives from the repository name; set the repository variable `GLOBE_BASE_PATH` to `/` for a root custom domain if configured. Verify the deployed page, workers, assets and geography loading at the actual URL. No legacy Pages redirect is required.
5. Build, test and pack from the merged commit, review the tarball, then publish the public unscoped `liquid-globe` package using authorized npm credentials. Verify install, API exports and CLI in a fresh directory.
6. Update VizHub AI Studio to use `liquid-globe` in a separate PR from its main branch. Rename the map provider, components and tests; reconcile lockfile and source-version metadata. Validate and deploy.
7. The final `@vizhub/quadstream@1.1.0` tombstone was published (maintainer confirmed) from the old-package release following [PR #73](https://github.com/vizhub-studio/quadstream/pull/73). Its source remains in Git history at `e944eb73b2d20c7e1e03d0931768271b47c7109a`. Do not republish it or unpublish historical releases. After the new package is live, verify whether the old package has been deprecated and, if needed, run `npm deprecate '@vizhub/quadstream' 'Renamed to liquid-globe. See https://www.npmjs.com/package/liquid-globe'`. No old-name compatibility release is required.

Repository settings, registry publication and downstream deployment are administrative operations, not performed by merging the source PR.
