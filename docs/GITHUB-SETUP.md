# Repository layout and where things ship

This repository holds the source of the `aa` command-line tool
(`cli/src/main.ts`, Deno). The open-source stack spans three repositories:

| Repository | Purpose |
|---|---|
| `antialienated/knowledge` | The canonical open knowledge corpus (CC BY 4.0) behind https://antialienate.com/knowledge. `aa law …` reads `manifest.json` and per-collection indexes directly from `https://raw.githubusercontent.com/antialienated/knowledge/main` (overridable via `AA_KNOWLEDGE_BASE_URL`). |
| `AntiAlienate/antialienate-cli` | This repository — the CLI source and release workflow. |
| `AntiAlienate/antialienate-mcp` | The MCP server. |

There are no other names. Older documents referred to organisations and
repositories that have since been removed; anything still pointing at them
is stale.

## How users install

```bash
curl -fsSL https://antialienate.com/install.sh | sh
```

The installer downloads from `https://get.antialienate.com/latest/` and
verifies the SHA-256 against `checksums.txt` there. Binaries are published
to that host by the release procedure in [RELEASING.md](../RELEASING.md);
the GitHub Release produced by `.github/workflows/release.yml` on a tag is a
mirror only.

## Verifying an install

```bash
aa --version
aa law sync            # prints the entry count and the knowledge commit it synced
aa law open kenya      # opens https://antialienate.com/knowledge/jurisdictions/kenya/
```
