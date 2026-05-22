# Ship the `aa` CLI to the world — 3 steps, ~3 minutes

You're here because Lovable built the CLI + installer, but Lovable can't push
to GitHub for you. That part takes you about 3 minutes. After this, anyone
in the world can run `curl -fsSL https://antialienate.com/install.sh | sh`
and get the `aa` binary.

---

## Step 1 — Connect this Lovable project to GitHub (60 sec, one-time)

1. In the Lovable editor, click the **+ (Plus)** button at the bottom-left of
   the chat input.
2. Choose **GitHub → Connect project**.
3. Authorize the Lovable GitHub App if prompted.
4. Pick the GitHub account or organization you want the repo under
   (recommended: an org named `AntiAlienate`).
5. Click **Create Repository**.

Lovable will push all the code (including `.github/workflows/release.yml`,
`public/install.sh`, and the `cli/` folder) to a fresh GitHub repo.

**Confirm the repo name.** The installer defaults to
`AntiAlienate/antialienate`. If yours is different (say
`yourname/antialienate-app`), open `public/install.sh` in Lovable and change
line 17:

```sh
REPO="${AA_REPO:-YourOrg/your-repo-name}"
```

Then **Publish** the app from the top-right so the updated installer goes live
at `https://antialienate.com/install.sh`.

---

## Step 2 — Cut the first release (30 sec)

You have two options. Both do the exact same thing.

### Option A — GitHub web UI (no terminal)

1. Go to `https://github.com/<your-org>/<your-repo>/releases/new`
2. Click **Choose a tag** → type `v0.1.0` → click **Create new tag: v0.1.0
   on publish**.
3. Title: `aa v0.1.0`
4. Leave description empty (it'll auto-generate).
5. Click **Publish release**.

### Option B — Terminal

```bash
git clone https://github.com/<your-org>/<your-repo>.git
cd <your-repo>
git tag v0.1.0
git push origin v0.1.0
```

Either way, the `Release aa CLI` workflow fires the moment the tag exists.

---

## Step 3 — Wait ~2 minutes, then verify

1. Go to the **Actions** tab in your GitHub repo.
2. Watch the **Release aa CLI** workflow run. It will:
   - Compile 5 binaries (macOS x64/arm64, Linux x64/arm64, Windows x64)
   - Generate `checksums.txt`
   - Attach all 6 files to a new release named `aa v0.1.0`
3. When the green checkmark appears, test it from any Mac or Linux machine:

```bash
curl -fsSL https://antialienate.com/install.sh | sh
aa --version
```

If you see `aa v0.1.0` printed, **you're shipped**. The world can now
install your CLI with one line.

---

## Future releases (15 sec each)

Every release after the first is just:

```bash
git tag v0.1.1 && git push origin v0.1.1
```

Or use the GitHub web UI's **Draft a new release** button. The workflow
rebuilds and republishes automatically. See `RELEASING.md` for the full
playbook (versioning strategy, rollback, manual triggers).

---

## Troubleshooting

**"Workflow didn't run"** — Check **Settings → Actions → General** in your
GitHub repo. Make sure **Allow all actions and reusable workflows** is on.

**"Release was created but binaries are missing"** — Open the failed workflow
run in the Actions tab. Most likely cause: `cli/scripts/build-all.sh` errored
for one platform. Click the failed step to see the log.

**"curl says 404"** — Either (a) the release hasn't finished publishing yet
(wait 2 min and retry), or (b) `AA_REPO` in `public/install.sh` doesn't match
your actual GitHub repo. Fix and re-publish the app.

**"Permission denied" when running `aa`** — Your shell can't find the binary.
Run the `export PATH=...` line the installer printed, then restart your
terminal.

---

That's the whole game. Lovable handles the code, GitHub handles the build,
your domain handles the distribution. Once Step 1 is done, you never touch
it again.