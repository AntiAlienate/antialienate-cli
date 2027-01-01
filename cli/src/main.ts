// `aa` — AntiAlienate CLI
// MIT licensed. Source: https://github.com/AntiAlienate/antialienate-cli
//
// A thin, dumb HTTP client. All intelligence lives behind authenticated
// edge functions on antialienate.com. Forking this binary gets you a curl
// wrapper — not the product.

import {
  CANONICAL_KNOWLEDGE_BRANCH,
  CANONICAL_KNOWLEDGE_REPO,
  CATALOG_SCHEMA_VERSION,
  entryGitHubUrl,
  entryWebUrl,
  fetchEntryContent,
  fetchKnowledgeCatalog,
  findEntry,
  formatJsonEntryForDisplay,
  type KnowledgeCatalog,
  type KnowledgeEntry,
  KnowledgeFetchError,
  listEntries,
  listJurisdictions,
  resolveKnowledgeBaseUrls,
  resolveKnowledgeWebUrl,
  searchCatalog,
} from "./knowledge.ts";

export const VERSION = "0.2.0";

const API_BASE = Deno.env.get("AA_API_BASE") ??
  "https://tlsgkascpiwgbckacxzd.supabase.co/functions/v1";
const WEB_BASE = Deno.env.get("AA_WEB_BASE") ?? "https://antialienate.com";

const CONFIG_DIR = `${Deno.env.get("HOME") ?? "."}/.antialienate`;
const CONFIG_FILE = `${CONFIG_DIR}/config.json`;
const CACHE_DIR = `${CONFIG_DIR}/cache`;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

type Config = { api_key?: string; user_id?: string };
type ApiError = Error & { status?: number; data?: Record<string, unknown> };

async function loadConfig(): Promise<Config> {
  try {
    return JSON.parse(await Deno.readTextFile(CONFIG_FILE)) as Config;
  } catch {
    return {};
  }
}

async function saveConfig(c: Config) {
  try {
    await Deno.mkdir(CONFIG_DIR, { recursive: true });
  } catch { /* ignore */ }
  await Deno.writeTextFile(CONFIG_FILE, JSON.stringify(c, null, 2));
  try {
    await Deno.chmod(CONFIG_FILE, 0o600);
  } catch { /* windows */ }
}

// deno-lint-ignore no-explicit-any
async function api(path: string, body: unknown, apiKey?: string): Promise<any> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": `aa-cli/${VERSION}`,
  };
  if (apiKey) headers["x-api-key"] = apiKey;
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  // deno-lint-ignore no-explicit-any
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), {
      status: res.status,
      data,
    });
  }
  return data;
}

function fail(msg: string, code = 1): never {
  console.error(`aa: ${msg}`);
  Deno.exit(code);
}
function ok(msg: string) {
  console.log(msg);
}
function jsonOut(v: unknown) {
  console.log(JSON.stringify(v, null, 2));
}

// ---------- commands ----------

async function cmdLogin() {
  ok("Requesting device code...");
  const start = await api("/cli-auth-device", {
    action: "start",
    version: VERSION,
    os: Deno.build.os,
  });
  console.log(`\n  Visit:  ${start.verification_uri}`);
  console.log(`  Code:   ${start.user_code}\n`);
  console.log(`(Or open: ${start.verification_uri_complete})\n`);

  // Open browser (best-effort)
  try {
    const opener = Deno.build.os === "darwin"
      ? "open"
      : Deno.build.os === "windows"
      ? "start"
      : "xdg-open";
    new Deno.Command(opener, { args: [start.verification_uri_complete] }).spawn();
  } catch { /* user can paste */ }

  const interval = (start.interval ?? 3) * 1000;
  const deadline = Date.now() + (start.expires_in ?? 900) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    try {
      const poll = await api("/cli-auth-device", {
        action: "poll",
        device_code: start.device_code,
      });
      if (poll.status === "approved") {
        await saveConfig({ api_key: poll.api_key, user_id: poll.user_id });
        ok(`\n✓ Linked. Try: aa whoami`);
        return;
      }
    } catch (e: unknown) {
      const err = e as ApiError;
      if (err.status === 410) fail("Code expired. Run `aa login` again.");
      if (err.status === 403) fail("Request denied.");
      // 202/pending -> loop
    }
  }
  fail("Timed out waiting for approval.");
}

async function cmdLogout() {
  try {
    await Deno.remove(CONFIG_FILE);
  } catch { /* ignore */ }
  ok("Logged out.");
}

async function requireKey(): Promise<string> {
  const c = await loadConfig();
  if (!c.api_key) fail("Not logged in. Run `aa login` first.");
  return c.api_key;
}

// deno-lint-ignore no-explicit-any
async function callRouter(command: string, args: Record<string, unknown> = {}, jsonMode = false): Promise<any> {
  const key = await requireKey();
  try {
    const res = await api("/cli-router", { command, args }, key);
    if (jsonMode) jsonOut(res.data ?? res);
    else return res.data ?? res;
  } catch (e: unknown) {
    const err = e as ApiError;
    if (err.status === 402) {
      console.error(
        `\n× ${err.data?.message || "Out of credits."} Need ${err.data?.needed}, have ${err.data?.balance}.`,
      );
      console.error(`  Top up: ${err.data?.topup_url || `${WEB_BASE}/pricing`}\n`);
      Deno.exit(2);
    }
    if (err.status === 429) fail("Rate limited. Try again in a minute.");
    if (err.status === 401) fail("Invalid or revoked API key. Run `aa login`.");
    fail(err.message);
  }
}

async function cmdWhoami() {
  const me = await callRouter("whoami");
  console.log(`User:    ${me.display_name || me.user_id}`);
  console.log(`Tier:    ${me.tier}`);
  console.log(`Credits: ${me.credits}`);
  console.log(`Today:   ${me.rate_limits.day.used} / ${me.rate_limits.day.limit} requests`);
}

async function cmdCredits() {
  const c = await callRouter("credits");
  console.log(`Balance:   ${c.balance}`);
  console.log(`Granted:   ${c.granted}`);
  console.log(`Purchased: ${c.purchased}`);
  console.log(`Top up:    ${c.topup_url}`);
}

// MCP installer — writes the AntiAlienate MCP server into each detected editor's config.
const MCP_TARGETS = [
  {
    name: "Claude Desktop (macOS)",
    path: `${Deno.env.get("HOME")}/Library/Application Support/Claude/claude_desktop_config.json`,
  },
  {
    name: "Claude Desktop (Linux)",
    path: `${Deno.env.get("HOME")}/.config/Claude/claude_desktop_config.json`,
  },
  { name: "Cursor", path: `${Deno.env.get("HOME")}/.cursor/mcp.json` },
  { name: "Continue", path: `${Deno.env.get("HOME")}/.continue/config.json` },
  { name: "Cline / Roo", path: `${Deno.env.get("HOME")}/.config/cline/mcp.json` },
];

// deno-lint-ignore no-explicit-any
async function readJsonIfExists(p: string): Promise<any | null> {
  try {
    return JSON.parse(await Deno.readTextFile(p));
  } catch {
    return null;
  }
}

async function writeJson(p: string, v: unknown) {
  await Deno.mkdir(p.split("/").slice(0, -1).join("/"), { recursive: true });
  await Deno.writeTextFile(p, JSON.stringify(v, null, 2));
}

async function cmdMcpInstall() {
  const key = await requireKey();
  const serverConfig = {
    command: "aa",
    args: ["mcp", "stdio"],
    env: { AA_API_KEY: key },
  };
  let installed = 0;
  for (const t of MCP_TARGETS) {
    try {
      const existing = (await readJsonIfExists(t.path)) ?? {};
      existing.mcpServers = existing.mcpServers ?? {};
      existing.mcpServers.antialienate = serverConfig;
      await writeJson(t.path, existing);
      console.log(`✓ ${t.name}\n    ${t.path}`);
      installed++;
    } catch {
      // Skip targets we can't write (wrong OS, missing dir, etc.)
    }
  }
  if (!installed) {
    fail("Couldn't find any supported editor configs. See https://antialienate.com/cli/mcp");
  }
  console.log(`\nLinked ${installed} editor(s). Restart them to pick up the new server.`);
}

async function cmdMcpStdio() {
  // Minimal stdio MCP shim. Forwards tool calls to cli-router.
  // Kept intentionally tiny — the real intelligence is server-side.
  await requireKey();
  const enc = new TextEncoder();
  const send = (msg: unknown) => Deno.stdout.writeSync(enc.encode(JSON.stringify(msg) + "\n"));

  send({
    jsonrpc: "2.0",
    id: 0,
    result: {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "antialienate", version: VERSION },
    },
  });

  const decoder = new TextDecoder();
  const buf: number[] = [];
  for await (const chunk of Deno.stdin.readable) {
    buf.push(...chunk);
    const text = decoder.decode(new Uint8Array(buf));
    const lines = text.split("\n");
    buf.length = 0;
    if (!text.endsWith("\n")) {
      const last = lines.pop()!;
      for (const c of last) buf.push(c.charCodeAt(0));
    }
    for (const line of lines) {
      if (!line.trim()) continue;
      // deno-lint-ignore no-explicit-any
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.method === "tools/list") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            tools: [
              {
                name: "aa_search",
                description: "Search your AntiAlienate case evidence",
                inputSchema: {
                  type: "object",
                  properties: { query: { type: "string" } },
                  required: ["query"],
                },
              },
              {
                name: "aa_ask",
                description: "Ask Liena a forensic question about your case",
                inputSchema: {
                  type: "object",
                  properties: { question: { type: "string" } },
                  required: ["question"],
                },
              },
              {
                name: "aa_timeline",
                description: "Get your incident timeline",
                inputSchema: {
                  type: "object",
                  properties: { from: { type: "string" }, to: { type: "string" } },
                },
              },
            ],
          },
        });
      } else if (msg.method === "tools/call") {
        const { name, arguments: a } = msg.params;
        const cmd = name === "aa_search" ? "search" : name === "aa_ask" ? "ask" : "timeline";
        try {
          const data = await callRouter(cmd, a ?? {});
          send({
            jsonrpc: "2.0",
            id: msg.id,
            result: { content: [{ type: "text", text: JSON.stringify(data) }] },
          });
        } catch (e: unknown) {
          const message = e instanceof Error ? e.message : String(e);
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message } });
        }
      }
    }
  }
}

export function jsonFlag(args: string[]): boolean {
  return args.includes("--json");
}

export function getOpt(args: string[], name: string): string | undefined {
  // Support both `--name=value` and `--name value`.
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

export function extractLawSearchQuery(tail: string[]): string {
  const valueFlags = new Set(["--country", "--type", "--limit"]);
  const words: string[] = [];
  for (let i = 0; i < tail.length; i++) {
    const a = tail[i];
    if (valueFlags.has(a)) {
      i++; // skip the value argument following the flag
      continue;
    }
    if (a.startsWith("--")) continue; // skip boolean flags (--json) and --flag=value
    words.push(a);
  }
  return words.join(" ").trim();
}

// ---------- aa law (public knowledge, zero credits) ----------

async function ensureCacheDir() {
  try {
    await Deno.mkdir(CACHE_DIR, { recursive: true });
  } catch { /* ignore */ }
}

async function loadCatalog(force = false): Promise<KnowledgeCatalog> {
  const manifestPath = `${CACHE_DIR}/manifest.json`;
  const configuredBases = resolveKnowledgeBaseUrls();

  if (!force) {
    try {
      const cached = JSON.parse(await Deno.readTextFile(manifestPath)) as KnowledgeCatalog;
      const validSchema = cached?.schema_version === CATALOG_SCHEMA_VERSION;
      const fresh = typeof cached?.fetched_at === "number" &&
        Date.now() - cached.fetched_at < CACHE_TTL_MS;
      const sameSource = typeof cached?.active_base_url === "string" &&
        configuredBases.includes(cached.active_base_url);
      if (validSchema && fresh && sameSource && Array.isArray(cached.entries)) {
        return cached;
      }
    } catch { /* cache miss or legacy v1 cache — re-fetch */ }
  }

  let catalog: KnowledgeCatalog;
  try {
    catalog = await fetchKnowledgeCatalog({
      userAgent: `aa-cli/${VERSION}`,
    });
  } catch (err) {
    if (err instanceof KnowledgeFetchError) {
      fail(`${err.message}`);
    }
    fail(`Couldn't reach knowledge repo: ${err instanceof Error ? err.message : String(err)}`);
  }

  await ensureCacheDir();
  await Deno.writeTextFile(manifestPath, JSON.stringify(catalog));
  return catalog;
}

function entryCacheFile(entryPath: string): string {
  const safeName = entryPath.replace(/[^A-Za-z0-9._-]/g, "__");
  return `${CACHE_DIR}/entries/${safeName}`;
}

async function loadEntryBody(
  entry: KnowledgeEntry,
  catalog: KnowledgeCatalog,
  force = false,
): Promise<{
  body: string;
  data?: unknown;
  url: string;
  fallbackUsed: boolean;
}> {
  const cachePath = entryCacheFile(entry.path);
  const canonicalUrl = `${catalog.active_base_url}/${entry.path}`;

  if (!force) {
    try {
      const stat = await Deno.stat(cachePath);
      const mtime = stat.mtime?.getTime() ?? 0;
      if (Date.now() - mtime < CACHE_TTL_MS) {
        const cached = await Deno.readTextFile(cachePath);
        if (entry.format === "json") {
          return {
            body: cached,
            data: JSON.parse(cached),
            url: canonicalUrl,
            fallbackUsed: catalog.fallback_used,
          };
        }
        return { body: cached, url: canonicalUrl, fallbackUsed: catalog.fallback_used };
      }
    } catch { /* cache miss */ }
  }

  let fetched;
  try {
    fetched = await fetchEntryContent(entry.path, {
      preferredBaseUrl: catalog.active_base_url,
      userAgent: `aa-cli/${VERSION}`,
    });
  } catch (err) {
    if (err instanceof KnowledgeFetchError) fail(err.message);
    fail(`Couldn't fetch ${entry.path}: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    await Deno.mkdir(`${CACHE_DIR}/entries`, { recursive: true });
    await Deno.writeTextFile(cachePath, fetched.body);
  } catch { /* non-fatal cache write error */ }

  return {
    body: fetched.body,
    data: fetched.data,
    url: fetched.url,
    fallbackUsed: fetched.fallbackUsed,
  };
}

function lawFooter(repo = CANONICAL_KNOWLEDGE_REPO) {
  console.log("");
  console.log("  Missing a jurisdiction or case? PR it:");
  console.log(`    https://github.com/${repo}`);
  console.log("  Need rebuttals, forensics, or court-ready PDFs?");
  console.log(`    Upgrade at ${WEB_BASE}`);
}

async function cmdLawJurisdictions(args: string[]) {
  const catalog = await loadCatalog();
  const j = listJurisdictions(catalog);
  if (jsonFlag(args)) return jsonOut(j);
  if (!j.length) {
    console.log("\n  No jurisdictions found in the knowledge base.");
    lawFooter(catalog.repository);
    return;
  }
  console.log(`\n  ${j.length} jurisdictions in the AntiAlienate knowledge base:\n`);
  const col = Math.max(...j.map((s) => s.length)) + 2;
  for (let i = 0; i < j.length; i += 2) {
    const a = j[i].padEnd(col, " ");
    const b = j[i + 1] ?? "";
    console.log(`    ${a}${b}`);
  }
  lawFooter(catalog.repository);
}

async function cmdLawCategories(args: string[]) {
  const catalog = await loadCatalog();
  const summary = catalog.categories.map((category) => ({
    category,
    count: catalog.counts[category] ?? 0,
  }));
  if (jsonFlag(args)) return jsonOut(summary);
  console.log(`\n  ${catalog.entries.length} entries across ${summary.length} categories:\n`);
  const col = Math.max(...summary.map((s) => s.category.length), 10) + 2;
  for (const s of summary) {
    console.log(`    ${s.category.padEnd(col, " ")} ${s.count}`);
  }
  console.log(`\n  List one:  aa law list playbooks`);
  lawFooter(catalog.repository);
}

async function cmdLawList(target: string | undefined, args: string[]) {
  if (!target) {
    fail(
      "Usage: aa law list <jurisdiction|category>   e.g. aa law list belgium | aa law list playbooks",
    );
  }
  const catalog = await loadCatalog();
  const result = listEntries(catalog, target);
  if (!result.entries.length) {
    fail(
      `No entries found for "${target}". Try: aa law jurisdictions  or  aa law categories`,
    );
  }
  if (jsonFlag(args)) {
    return jsonOut(
      result.entries.map((h) => ({
        id: h.id,
        category: h.category,
        collection: h.collection,
        path: h.path,
        format: h.format,
        ...(h.title ? { title: h.title } : {}),
        ...(h.jurisdiction ? { jurisdiction: h.jurisdiction } : {}),
      })),
    );
  }
  console.log(`\n  ${result.entries.length} entries in ${result.label}:\n`);
  for (const h of result.entries) {
    const label = h.title ? `${h.category}/${h.id}  — ${h.title}` : `${h.category}/${h.id}`;
    console.log(`    ${label}`);
  }
  console.log(`\n  Read one:  aa law cite ${result.entries[0].category}/${result.entries[0].id}`);
  lawFooter(catalog.repository);
}

async function cmdLawSearch(query: string, args: string[]) {
  if (!query.trim()) {
    fail(
      'Usage: aa law search "<query>" [--country=us] [--type=case-law|playbooks|statutes|evidence|case-studies|practitioners|jurisdictions]',
    );
  }
  const country = getOpt(args, "country")?.toLowerCase();
  const type = getOpt(args, "type")?.toLowerCase();
  const parsedLimit = parseInt(getOpt(args, "limit") || "10", 10);
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 10;

  const catalog = await loadCatalog();
  const top = await searchCatalog(catalog, query, {
    country,
    type,
    limit,
    maxContentScans: 15,
    scanContent: async (entry) => {
      try {
        const res = await loadEntryBody(entry, catalog);
        return res.body;
      } catch {
        return null;
      }
    },
  });

  if (jsonFlag(args)) return jsonOut(top);
  if (!top.length) {
    console.log(`\n  No matches for "${query}".`);
    lawFooter(catalog.repository);
    return;
  }
  console.log(`\n  ${top.length} match${top.length === 1 ? "" : "es"} for "${query}":\n`);
  for (const h of top) {
    console.log(`    [${h.category}] ${h.id}  (score ${h.score})`);
    if (h.snippet) console.log(`      …${h.snippet}…`);
  }
  console.log(`\n  Read one:  aa law cite ${top[0].category}/${top[0].id}`);
  lawFooter(catalog.repository);
}

async function cmdLawCite(id: string | undefined, args: string[]) {
  if (!id) {
    fail(
      "Usage: aa law cite <id>   e.g. aa law cite belgium/penal-code-art-432 | aa law cite playbooks/accused-of-alienation",
    );
  }
  const catalog = await loadCatalog();
  const entry = findEntry(catalog, id);
  if (!entry) {
    fail(`No entry found for "${id}". Try: aa law search "${id}"  or  aa law categories`);
  }

  const fetched = await loadEntryBody(entry, catalog);
  const webBase = resolveKnowledgeWebUrl();
  const webUrl = entryWebUrl(entry.path, webBase);
  const githubUrl = entryGitHubUrl(entry.path, catalog.repository, CANONICAL_KNOWLEDGE_BRANCH);

  if (jsonFlag(args)) {
    return jsonOut({
      id: entry.id,
      category: entry.category,
      collection: entry.collection,
      path: entry.path,
      format: entry.format,
      repository: catalog.repository,
      manifest_version: catalog.manifest_version,
      manifest_generated: catalog.generated,
      source: fetched.url,
      github: githubUrl,
      web: webUrl,
      fallback_used: fetched.fallbackUsed,
      ...(entry.format === "json" && fetched.data !== undefined ? { data: fetched.data } : {}),
      body: fetched.body,
    });
  }

  if (entry.format === "json" && fetched.data !== undefined) {
    console.log(formatJsonEntryForDisplay(entry, fetched.data));
  } else {
    console.log(fetched.body);
  }
  console.log("");
  console.log("─".repeat(60));
  console.log(`  Source:     ${fetched.url}`);
  console.log(`  Repository: https://github.com/${catalog.repository}`);
  if (catalog.manifest_version || catalog.generated) {
    const ver = catalog.manifest_version ? `v${catalog.manifest_version}` : "";
    const gen = catalog.generated ? ` (${catalog.generated})` : "";
    console.log(`  Manifest:   ${ver}${gen}`.trimEnd());
  }
  console.log(`  Permalink:  ${githubUrl}`);
  console.log(`  Web:        ${webUrl}`);
  lawFooter(catalog.repository);
}

async function cmdLawSync() {
  ok("Refreshing knowledge cache…");
  const catalog = await loadCatalog(true);
  const ver = catalog.manifest_version ? `manifest v${catalog.manifest_version}` : "manifest";
  const fb = catalog.fallback_used ? " [fallback]" : "";
  ok(
    `✓ Synced ${catalog.entries.length} entries across ${catalog.categories.length} categories (${ver}${fb})`,
  );
  ok(`  Source: ${catalog.source_url}`);
}

async function cmdLawOpen(id: string | undefined) {
  if (!id) fail("Usage: aa law open <id>");
  const catalog = await loadCatalog();
  const entry = findEntry(catalog, id);
  if (!entry) fail(`No entry found for "${id}". Try: aa law search "<query>"`);
  const url = entryWebUrl(entry.path, resolveKnowledgeWebUrl());
  try {
    const opener = Deno.build.os === "darwin"
      ? "open"
      : Deno.build.os === "windows"
      ? "start"
      : "xdg-open";
    new Deno.Command(opener, { args: [url] }).spawn();
    ok(`Opening ${url}`);
  } catch {
    ok(url);
  }
}

function cmdLaw(rest: string[]) {
  const sub = rest[0];
  const tail = rest.slice(1);
  switch (sub) {
    case "jurisdictions":
    case "j":
      return cmdLawJurisdictions(tail);
    case "categories":
    case "cats":
      return cmdLawCategories(tail);
    case "list":
    case "ls":
      return cmdLawList(tail[0], tail);
    case "search":
    case "s":
      return cmdLawSearch(extractLawSearchQuery(tail), tail);
    case "cite":
    case "show":
      return cmdLawCite(tail[0], tail);
    case "sync":
      return cmdLawSync();
    case "open":
      return cmdLawOpen(tail[0]);
    default:
      console.log(`aa law — public case-law, statutes, playbooks, and research. Zero credits, zero server.

  aa law categories                        List all manifest categories and counts
  aa law jurisdictions                     List all jurisdictions
  aa law list <jurisdiction|category>      List entries in a jurisdiction or category
                                           e.g. aa law list belgium | aa law list playbooks
  aa law search "<query>" [--country=us]   Search across the knowledge base
                          [--type=case-law|case-studies|playbooks|statutes|evidence|practitioners|jurisdictions|clinical|templates]
                          [--limit=10] [--json]
  aa law cite <id> [--json]                Print a court-ready citation
                                           e.g. aa law cite belgium/penal-code-art-432
                                                aa law cite playbooks/accused-of-alienation
  aa law open <id>                         Open the rendered page in your browser
  aa law sync                              Refresh local cache now

Source: https://github.com/${CANONICAL_KNOWLEDGE_REPO}
Override: AA_KNOWLEDGE_BASE_URL (default: https://raw.githubusercontent.com/${CANONICAL_KNOWLEDGE_REPO}/${CANONICAL_KNOWLEDGE_BRANCH})
`);
  }
}

const HELP = `aa — AntiAlienate CLI v${VERSION}

  aa login                       Link this machine to your account
  aa whoami                      Show tier, credits, daily usage
  aa credits                     Credit balance + top-up URL
  aa logout

  aa list <type>                 evidence | incidents | rebuttals | source-files
  aa search "<query>" [--json]   Forensic search
  aa timeline [--from --to]

  aa upload <file...>            Upload to your vault (1 credit/file)
  aa ask "<question>" [--json]   Ask Liena (3 credits/turn)
  aa export pdf <report-type>    Court-ready export (5–100 credits)

  aa law <subcommand>            Public knowledge base (FREE, no login)
                                   categories | jurisdictions | list | search | cite | open | sync

  aa mcp install                 Wire MCP into Claude Desktop, Cursor, Continue
  aa mcp stdio                   (used by editors — don't call directly)

Docs: ${WEB_BASE}/cli
`;

async function main() {
  const [cmd, ...rest] = Deno.args;
  switch (cmd) {
    case undefined:
    case "help":
    case "-h":
    case "--help":
      console.log(HELP);
      return;
    case "--version":
    case "-v":
    case "version":
      console.log(VERSION);
      return;
    case "login":
      return cmdLogin();
    case "logout":
      return cmdLogout();
    case "whoami":
      return cmdWhoami();
    case "credits":
      return cmdCredits();
    case "list":
      return callRouter("list", { type: rest[0] || "evidence" }, jsonFlag(rest));
    case "search":
      return callRouter(
        "search",
        { query: rest.filter((a) => !a.startsWith("--")).join(" ") },
        jsonFlag(rest),
      );
    case "timeline":
      return callRouter(
        "timeline",
        { from: getOpt(rest, "from"), to: getOpt(rest, "to") },
        jsonFlag(rest),
      );
    case "upload": {
      const files = rest.filter((a) => !a.startsWith("--"));
      if (!files.length) fail("Usage: aa upload <file...>");
      for (const f of files) {
        const stat = await Deno.stat(f).catch(() => null);
        if (!stat) {
          console.error(`× ${f} not found`);
          continue;
        }
        const bytes = await Deno.readFile(f);
        const b64 = btoa(String.fromCharCode(...bytes));
        const res = await callRouter("upload", {
          filename: f.split("/").pop(),
          content_base64: b64,
        });
        console.log(`✓ ${f}`);
        if (jsonFlag(rest)) jsonOut(res);
      }
      return;
    }
    case "ask": {
      const q = rest.filter((a) => !a.startsWith("--")).join(" ");
      if (!q) fail('Usage: aa ask "<question>"');
      const res = await callRouter("ask", { question: q }, jsonFlag(rest));
      if (!jsonFlag(rest) && res?.answer) console.log(res.answer);
      return;
    }
    case "export": {
      const sub = rest[0];
      if (sub !== "pdf") fail("Usage: aa export pdf <report-type>");
      const type = rest[1] || "timeline";
      const out = getOpt(rest, "out") || `aa-${type}-${Date.now()}.pdf`;
      // deno-lint-ignore no-explicit-any
      const res: any = await callRouter("export.pdf", { report_type: type });
      if (res?.url) {
        const buf = new Uint8Array(await (await fetch(res.url)).arrayBuffer());
        await Deno.writeFile(out, buf);
        ok(`✓ ${out}`);
      } else jsonOut(res);
      return;
    }
    case "mcp": {
      const sub = rest[0];
      if (sub === "install") return cmdMcpInstall();
      if (sub === "stdio") return cmdMcpStdio();
      return fail("Usage: aa mcp install | aa mcp stdio");
    }
    case "law":
      return cmdLaw(rest);
    default:
      fail(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

if (import.meta.main) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
