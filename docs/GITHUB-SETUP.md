# Repository layout and where things ship

This repository holds the source of the `aa` command-line tool
(`cli/src/main.ts`, Deno). It is one of three repositories in the
`AntiAlienate` organisation:

| Repository | Purpose |
|---|---|
| `AntiAlienate/knowledge` | The open knowledge corpus (CC BY 4.0) behind knowledge.antialienate.com. `aa law …` reads this repository's tree directly. |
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
aa law open kenya      # opens https://knowledge.antialienate.com/jurisdictions/kenya/
```
