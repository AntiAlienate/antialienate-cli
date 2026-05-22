# Releasing the `aa` CLI

End-to-end: from a code change to a binary anyone can install with one line.

## One-time setup

1. Confirm the GitHub repo that hosts this codebase. The installer at
   `public/install.sh` and the release workflow both default to
   **`AntiAlienate/antialienate`**.

   If your repo has a different name, update `AA_REPO` at the top of
   `public/install.sh` so the installer pulls from the right place. The
   workflow itself always releases to whatever repo it's running in, so no
   change needed there.

2. That's it. No tokens, no secrets — the workflow uses the built-in
   `GITHUB_TOKEN`.

## Cutting a release

From your local clone of the repo, on the branch you want to ship:

```bash
git tag v0.1.0
git push origin v0.1.0
```

That's the whole release process. The `Release aa CLI` workflow will:

1. Compile 5 binaries with Deno (macOS x64/arm64, Linux x64/arm64, Windows x64)
2. Generate `checksums.txt` (SHA256 for each binary)
3. Create a GitHub Release named `aa v0.1.0` with auto-generated release notes
4. Attach all 6 files (5 binaries + checksums)

Total runtime: ~2 minutes.

## Verifying the release

After the workflow finishes:

```bash
# Should download and install the binary you just released
curl -fsSL https://antialienate.com/install.sh | sh

# Should print the version
aa --version
```

The installer verifies SHA256 automatically. If you see `✓ Checksum verified`
the release is good.

## Manual trigger (without a tag)

You can also run the workflow from the GitHub Actions tab via
**Run workflow → tag: v0.1.1**. Useful for re-running a failed release without
having to delete and recreate a tag.

## Versioning

Use semver:

- `v0.1.x` — Phase 1 CLI (free `aa law` commands)
- `v0.2.x` — adds authenticated forensic commands
- `v1.0.0` — stable, public launch

## Rollback

If a release ships broken:

```bash
# Delete the tag locally and remotely
git tag -d v0.1.0
git push origin :refs/tags/v0.1.0
```

Then delete the GitHub Release from the Releases page. The installer will
fall back to the previous `latest` release automatically.