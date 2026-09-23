# Releasing the `aa` CLI

End-to-end: from a code change to a binary anyone can install with one line.

## Where users get binaries

`curl -fsSL https://antialienate.com/install.sh | sh` downloads
`https://get.antialienate.com/latest/<asset>` and verifies it against
`https://get.antialienate.com/latest/checksums.txt`. Pinned installs use
`https://get.antialienate.com/vX.Y.Z/…` (`AA_VERSION=vX.Y.Z`).

`get.antialienate.com` is an object store (Cloudflare R2 bucket `aa-cli`,
custom domain). Each release is a prefix:

```
vX.Y.Z/aa-linux-x64
vX.Y.Z/aa-linux-arm64
vX.Y.Z/aa-macos-x64
vX.Y.Z/aa-macos-arm64
vX.Y.Z/aa-windows-x64.exe
vX.Y.Z/checksums.txt
latest/…            (same six files; what the installer resolves by default)
```

The GitHub Release created by `.github/workflows/release.yml` is a
convenience mirror; it does not feed the installer.

## Cutting a release

1. Bump `VERSION` in `cli/src/main.ts` and commit.

2. Build all five targets and the checksum file:

   ```bash
   cd cli
   mkdir -p dist
   for t in x86_64-unknown-linux-gnu:aa-linux-x64 \
            aarch64-unknown-linux-gnu:aa-linux-arm64 \
            x86_64-apple-darwin:aa-macos-x64 \
            aarch64-apple-darwin:aa-macos-arm64 \
            x86_64-pc-windows-msvc:aa-windows-x64.exe; do
     deno compile --allow-all --target "${t%%:*}" --output "dist/${t##*:}" src/main.ts
   done
   (cd dist && sha256sum aa-* > checksums.txt)
   ```

3. Upload the six files to `vX.Y.Z/` in the `aa-cli` bucket (R2 API token
   with object write on that bucket; the account is the AntiAlienate
   Cloudflare account, not AutomateScale's). Verify from the public host
   before touching `latest/`:

   ```bash
   for f in aa-linux-x64 aa-linux-arm64 aa-macos-x64 aa-macos-arm64 aa-windows-x64.exe checksums.txt; do
     curl -fsSLo "$f" "https://get.antialienate.com/vX.Y.Z/$f"
   done
   sha256sum -c checksums.txt
   ./aa-linux-x64 --version      # must print X.Y.Z
   ```

4. Upload the same six files to `latest/`, then run the public installer
   into a clean HOME and confirm `aa --version` and `aa law open kenya`.

5. Optionally tag (`git tag vX.Y.Z && git push origin vX.Y.Z`) so the
   workflow attaches CI-built binaries to a GitHub Release. Those binaries
   are built independently and will have different checksums from the
   installer's.

## Rollback

Every previous release stays under its own prefix. To roll `latest/` back,
copy the six files from the previous `vX.Y.Z/` prefix over `latest/`.
Never delete a versioned prefix that a pinned install may still reference.

## Versioning

Use semver:

- `v0.1.x` — Phase 1 CLI (free `aa law` commands)
- `v0.2.x` — adds authenticated forensic commands
- `v1.0.0` — stable, public launch
