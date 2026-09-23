// `aa` — AntiAlienate CLI
// MIT licensed. Source: https://github.com/AntiAlienate/antialienate-cli
//
// A thin, dumb HTTP client. All intelligence lives behind authenticated
// edge functions on antialienate.com. Forking this binary gets you a curl
// wrapper — not the product.

const API_BASE = Deno.env.get("AA_API_BASE")
  ?? "https://tlsgkascpiwgbckacxzd.supabase.co/functions/v1";
const WEB_BASE = Deno.env.get("AA_WEB_BASE") ?? "https://antialienate.com";
const VERSION  = "0.1.1";

const CONFIG_DIR = `${Deno.env.get("HOME") ?? "."}/.antialienate`;
const CONFIG_FILE = `${CONFIG_DIR}/config.json`;
const CACHE_DIR  = `${CONFIG_DIR}/cache`;

// Public knowledge repo — zero-credit, zero-server law lookup.
const KNOWLEDGE_REPO  = "AntiAlienate/knowledge";
// Rendered knowledge site — every entry lives at /<path-without-.md>/.
const KNOWLEDGE_WEB   = Deno.env.get("AA_KNOWLEDGE_WEB") ?? "https://knowledge.antialienate.com";
const KNOWLEDGE_BRANCH = "main";
const KNOWLEDGE_RAW   = `https://raw.githubusercontent.com/${KNOWLEDGE_REPO}/${KNOWLEDGE_BRANCH}`;
const KNOWLEDGE_API   = `https://api.github.com/repos/${KNOWLEDGE_REPO}`;
const CACHE_TTL_MS    = 7 * 24 * 60 * 60 * 1000; // 7 days

type Config = { api_key?: string; user_id?: string };

async function loadConfig(): Promise<Config> {
  try { return JSON.parse(await Deno.readTextFile(CONFIG_FILE)); }
  catch { return {}; }
}
async function saveConfig(c: Config) {
  try { await Deno.mkdir(CONFIG_DIR, { recursive: true }); } catch { /* */ }
  await Deno.writeTextFile(CONFIG_FILE, JSON.stringify(c, null, 2));
  try { await Deno.chmod(CONFIG_FILE, 0o600); } catch { /* windows */ }
}

async function api(path: string, body: unknown, apiKey?: string): Promise<any> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": `aa-cli/${VERSION}` };
  if (apiKey) headers["x-api-key"] = apiKey;
  const res = await fetch(`${API_BASE}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  let data: any; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok) throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

function fail(msg: string, code = 1): never { console.error(`aa: ${msg}`); Deno.exit(code); }
function ok(msg: string) { console.log(msg); }
function jsonOut(v: unknown) { console.log(JSON.stringify(v, null, 2)); }

// ---------- commands ----------

async function cmdLogin() {
  ok("Requesting device code...");
  const start = await api("/cli-auth-device", {
    action: "start", version: VERSION, os: Deno.build.os,
  });
  console.log(`\n  Visit:  ${start.verification_uri}`);
  console.log(`  Code:   ${start.user_code}\n`);
  console.log(`(Or open: ${start.verification_uri_complete})\n`);

  // Open browser (best-effort)
  try {
    const opener = Deno.build.os === "darwin" ? "open"
      : Deno.build.os === "windows" ? "start" : "xdg-open";
    new Deno.Command(opener, { args: [start.verification_uri_complete] }).spawn();
  } catch { /* user can paste */ }

  const interval = (start.interval ?? 3) * 1000;
  const deadline = Date.now() + (start.expires_in ?? 900) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    try {
      const poll = await api("/cli-auth-device", { action: "poll", device_code: start.device_code });
      if (poll.status === "approved") {
        await saveConfig({ api_key: poll.api_key, user_id: poll.user_id });
        ok(`\n✓ Linked. Try: aa whoami`);
        return;
      }
    } catch (e: any) {
      if (e.status === 410) fail("Code expired. Run `aa login` again.");
      if (e.status === 403) fail("Request denied.");
      // 202/pending → loop
    }
  }
  fail("Timed out waiting for approval.");
}

async function cmdLogout() {
  try { await Deno.remove(CONFIG_FILE); } catch { /* */ }
  ok("Logged out.");
}

async function requireKey(): Promise<string> {
  const c = await loadConfig();
  if (!c.api_key) fail("Not logged in. Run `aa login` first.");
  return c.api_key!;
}

async function callRouter(command: string, args: Record<string, unknown> = {}, jsonMode = false) {
  const key = await requireKey();
  try {
    const res = await api("/cli-router", { command, args }, key);
    if (jsonMode) jsonOut(res.data ?? res);
    else return res.data ?? res;
  } catch (e: any) {
    if (e.status === 402) {
      console.error(`\n× ${e.data?.message || "Out of credits."} Need ${e.data?.needed}, have ${e.data?.balance}.`);
      console.error(`  Top up: ${e.data?.topup_url || `${WEB_BASE}/pricing`}\n`);
      Deno.exit(2);
    }
    if (e.status === 429) fail("Rate limited. Try again in a minute.");
    if (e.status === 401) fail("Invalid or revoked API key. Run `aa login`.");
    fail(e.message);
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
  { name: "Claude Desktop (macOS)", path: `${Deno.env.get("HOME")}/Library/Application Support/Claude/claude_desktop_config.json` },
  { name: "Claude Desktop (Linux)", path: `${Deno.env.get("HOME")}/.config/Claude/claude_desktop_config.json` },
  { name: "Cursor",                 path: `${Deno.env.get("HOME")}/.cursor/mcp.json` },
  { name: "Continue",               path: `${Deno.env.get("HOME")}/.continue/config.json` },
  { name: "Cline / Roo",            path: `${Deno.env.get("HOME")}/.config/cline/mcp.json` },
];

async function readJsonIfExists(p: string): Promise<any | null> {
  try { return JSON.parse(await Deno.readTextFile(p)); } catch { return null; }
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
    } catch (e: any) {
      // Skip targets we can't write (wrong OS, missing dir, etc.)
    }
  }
  if (!installed) fail("Couldn't find any supported editor configs. See https://antialienate.com/cli/mcp");
  console.log(`\nLinked ${installed} editor(s). Restart them to pick up the new server.`);
}

async function cmdMcpStdio() {
  // Minimal stdio MCP shim. Forwards tool calls to cli-router.
  // Kept intentionally tiny — the real intelligence is server-side.
  const key = await requireKey();
  const enc = new TextEncoder();
  const send = (msg: unknown) => Deno.stdout.writeSync(enc.encode(JSON.stringify(msg) + "\n"));

  send({ jsonrpc: "2.0", id: 0, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "antialienate", version: VERSION } } });

  const decoder = new TextDecoder();
  const buf: number[] = [];
  for await (const chunk of Deno.stdin.readable) {
    buf.push(...chunk);
    const text = decoder.decode(new Uint8Array(buf));
    const lines = text.split("\n"); buf.length = 0;
    if (!text.endsWith("\n")) { const last = lines.pop()!; for (const c of last) buf.push(c.charCodeAt(0)); }
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg: any; try { msg = JSON.parse(line); } catch { continue; }
      if (msg.method === "tools/list") {
        send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
          { name: "aa_search",   description: "Search your AntiAlienate case evidence", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
          { name: "aa_ask",      description: "Ask Liena a forensic question about your case",  inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } },
          { name: "aa_timeline", description: "Get your incident timeline",                     inputSchema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } } } },
        ] } });
      } else if (msg.method === "tools/call") {
        const { name, arguments: a } = msg.params;
        const cmd = name === "aa_search" ? "search" : name === "aa_ask" ? "ask" : "timeline";
        try {
          const data = await callRouter(cmd, a ?? {});
          send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
        } catch (e: any) {
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: e.message } });
        }
      }
    }
  }
}

function jsonFlag(args: string[]): boolean { return args.includes("--json"); }
function getOpt(args: string[], name: string): string | undefined {
  // Support both `--name=value` and `--name value`.
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

// ---------- aa law (public knowledge, zero credits) ----------

type LawManifest = {
  fetched_at: number;
  sha: string;
  files: { path: string; sha: string; size: number }[];
};

async function ensureCacheDir() {
  try { await Deno.mkdir(CACHE_DIR, { recursive: true }); } catch { /* */ }
}

async function loadManifest(force = false): Promise<LawManifest> {
  const manifestPath = `${CACHE_DIR}/manifest.json`;
  if (!force) {
    try {
      const m: LawManifest = JSON.parse(await Deno.readTextFile(manifestPath));
      if (Date.now() - m.fetched_at < CACHE_TTL_MS) return m;
    } catch { /* fall through */ }
  }
  // Resolve current main SHA + recursive tree.
  const refRes = await fetch(`${KNOWLEDGE_API}/commits/${KNOWLEDGE_BRANCH}`, {
    headers: { "User-Agent": `aa-cli/${VERSION}`, "Accept": "application/vnd.github+json" },
  });
  if (!refRes.ok) fail(`Couldn't reach knowledge repo (HTTP ${refRes.status}). Try again later.`);
  const sha = (await refRes.json()).sha as string;
  const treeRes = await fetch(`${KNOWLEDGE_API}/git/trees/${sha}?recursive=1`, {
    headers: { "User-Agent": `aa-cli/${VERSION}`, "Accept": "application/vnd.github+json" },
  });
  if (!treeRes.ok) fail(`Couldn't fetch knowledge tree (HTTP ${treeRes.status}).`);
  const tree = await treeRes.json();
  const files = (tree.tree as any[])
    .filter((n) => n.type === "blob" && typeof n.path === "string" && n.path.endsWith(".md"))
    .map((n) => ({ path: n.path as string, sha: n.sha as string, size: n.size as number }));
  const manifest: LawManifest = { fetched_at: Date.now(), sha, files };
  await ensureCacheDir();
  await Deno.writeTextFile(manifestPath, JSON.stringify(manifest));
  return manifest;
}

async function fetchEntry(path: string, sha: string): Promise<string> {
  await ensureCacheDir();
  const cachePath = `${CACHE_DIR}/blobs/${sha}.md`;
  try { return await Deno.readTextFile(cachePath); } catch { /* miss */ }
  const res = await fetch(`${KNOWLEDGE_RAW}/${path}`, {
    headers: { "User-Agent": `aa-cli/${VERSION}` },
  });
  if (!res.ok) fail(`Couldn't fetch ${path} (HTTP ${res.status}).`);
  const text = await res.text();
  try { await Deno.mkdir(`${CACHE_DIR}/blobs`, { recursive: true }); } catch { /* */ }
  await Deno.writeTextFile(cachePath, text);
  return text;
}

function slug(path: string): string {
  // case-law/belgium/penal-code-art-432.md  →  belgium/penal-code-art-432
  return path.replace(/^[^/]+\//, "").replace(/\.md$/, "");
}

function caseLawJurisdictions(m: LawManifest): string[] {
  const set = new Set<string>();
  for (const f of m.files) {
    if (!f.path.startsWith("case-law/")) continue;
    const parts = f.path.split("/");
    if (parts.length >= 3) set.add(parts[1]);
  }
  return [...set].sort();
}

function lawFooter() {
  console.log("");
  console.log("  Missing a jurisdiction or case? PR it:");
  console.log(`    https://github.com/${KNOWLEDGE_REPO}`);
  console.log("  Need rebuttals, forensics, or court-ready PDFs?");
  console.log(`    Upgrade at ${WEB_BASE}`);
}

async function cmdLawJurisdictions(args: string[]) {
  const m = await loadManifest();
  const j = caseLawJurisdictions(m);
  if (jsonFlag(args)) return jsonOut(j);
  console.log(`\n  ${j.length} jurisdictions in the AntiAlienate knowledge base:\n`);
  // Two-column print.
  const col = Math.max(...j.map((s) => s.length)) + 2;
  for (let i = 0; i < j.length; i += 2) {
    const a = j[i].padEnd(col, " ");
    const b = j[i + 1] ?? "";
    console.log(`    ${a}${b}`);
  }
  lawFooter();
}

async function cmdLawList(jurisdiction: string | undefined, args: string[]) {
  if (!jurisdiction) fail("Usage: aa law list <jurisdiction>");
  const m = await loadManifest();
  const prefix = `case-law/${jurisdiction.toLowerCase()}/`;
  const hits = m.files.filter((f) => f.path.toLowerCase().startsWith(prefix));
  if (!hits.length) fail(`No entries found for "${jurisdiction}". Try: aa law jurisdictions`);
  if (jsonFlag(args)) return jsonOut(hits.map((h) => ({ id: slug(h.path), path: h.path, sha: h.sha })));
  console.log(`\n  ${hits.length} entries in ${jurisdiction}:\n`);
  for (const h of hits) {
    const id = slug(h.path);
    console.log(`    ${id}`);
  }
  console.log(`\n  Read one:  aa law cite ${slug(hits[0].path)}`);
  lawFooter();
}

async function cmdLawSearch(query: string, args: string[]) {
  if (!query.trim()) fail('Usage: aa law search "<query>" [--country=us] [--type=case-law]');
  const country = getOpt(args, "country")?.toLowerCase();
  const type    = getOpt(args, "type")?.toLowerCase();
  const limit   = parseInt(getOpt(args, "limit") || "10", 10);

  const m = await loadManifest();
  let candidates = m.files;
  if (type)    candidates = candidates.filter((f) => f.path.toLowerCase().startsWith(`${type}/`));
  if (country) candidates = candidates.filter((f) => f.path.toLowerCase().includes(`/${country}/`));

  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  type Hit = { id: string; path: string; sha: string; score: number; snippet: string };
  const hits: Hit[] = [];

  // Quick path-name pre-filter for performance, then content-fetch top N.
  const scored = candidates.map((f) => {
    const p = f.path.toLowerCase();
    let s = 0;
    for (const t of tokens) if (p.includes(t)) s += 3;
    return { f, s };
  }).sort((a, b) => b.s - a.s);

  const toScan = scored.slice(0, 40); // bound network calls
  for (const { f, s } of toScan) {
    let body = "";
    try { body = (await fetchEntry(f.path, f.sha)).toLowerCase(); } catch { continue; }
    let score = s;
    for (const t of tokens) {
      const occ = body.split(t).length - 1;
      score += occ;
    }
    if (score === 0) continue;
    // Snippet = first match window.
    let snippet = "";
    for (const t of tokens) {
      const i = body.indexOf(t);
      if (i >= 0) {
        const start = Math.max(0, i - 60);
        snippet = body.slice(start, Math.min(body.length, i + 120)).replace(/\s+/g, " ");
        break;
      }
    }
    hits.push({ id: slug(f.path), path: f.path, sha: f.sha, score, snippet });
  }

  hits.sort((a, b) => b.score - a.score);
  const top = hits.slice(0, limit);

  if (jsonFlag(args)) return jsonOut(top);
  if (!top.length) { console.log(`\n  No matches for "${query}".`); lawFooter(); return; }
  console.log(`\n  ${top.length} match${top.length === 1 ? "" : "es"} for "${query}":\n`);
  for (const h of top) {
    console.log(`    ${h.id}  (score ${h.score})`);
    if (h.snippet) console.log(`      …${h.snippet}…`);
  }
  console.log(`\n  Read one:  aa law cite ${top[0].id}`);
  lawFooter();
}

function findEntry(m: LawManifest, id: string) {
  const clean = id.replace(/^\/+|\/+$/g, "");
  const path = `case-law/${clean}.md`;
  return m.files.find((f) => f.path.toLowerCase() === path.toLowerCase())
      ?? m.files.find((f) => f.path.toLowerCase() === `${clean.toLowerCase()}.md`)
      ?? m.files.find((f) => f.path.toLowerCase().endsWith(`/${clean.toLowerCase()}.md`));
}

function entryUrl(path: string): string {
  // case-law/belgium/penal-code-art-432.md -> https://knowledge.antialienate.com/case-law/belgium/penal-code-art-432/
  // case-law/italy/README.md               -> https://knowledge.antialienate.com/case-law/italy/
  return `${KNOWLEDGE_WEB}/${path.replace(/\/README\.md$/, "").replace(/\.md$/, "")}/`;
}

async function cmdLawCite(id: string | undefined, args: string[]) {
  if (!id) fail("Usage: aa law cite <id>   e.g. aa law cite belgium/penal-code-art-432");
  const m = await loadManifest();
  const file = findEntry(m, id);
  if (!file) fail(`No entry found for "${id}". Try: aa law list <jurisdiction>`);
  const body = await fetchEntry(file.path, file.sha);
  if (jsonFlag(args)) {
    return jsonOut({
      id: slug(file.path),
      path: file.path,
      sha: file.sha,
      manifest_sha: m.sha,
      source: `${KNOWLEDGE_RAW}/${file.path}`,
      github: `https://github.com/${KNOWLEDGE_REPO}/blob/${m.sha}/${file.path}`,
      web: entryUrl(file.path),
      body,
    });
  }
  console.log(body);
  console.log("");
  console.log("─".repeat(60));
  console.log(`  Source:   ${KNOWLEDGE_RAW}/${file.path}`);
  console.log(`  Provenance (commit SHA):  ${m.sha}`);
  console.log(`  Permalink: https://github.com/${KNOWLEDGE_REPO}/blob/${m.sha}/${file.path}`);
  console.log(`  Web:      ${entryUrl(file.path)}`);
  lawFooter();
}

async function cmdLawSync() {
  ok("Refreshing knowledge cache…");
  const m = await loadManifest(true);
  ok(`✓ Synced ${m.files.length} entries  (commit ${m.sha.slice(0, 7)})`);
}

async function cmdLawOpen(id: string | undefined) {
  if (!id) fail("Usage: aa law open <id>");
  const m = await loadManifest();
  const file = findEntry(m, id);
  if (!file) fail(`No entry found for "${id}". Try: aa law search "<query>"`);
  const url = entryUrl(file.path);
  try {
    const opener = Deno.build.os === "darwin" ? "open"
      : Deno.build.os === "windows" ? "start" : "xdg-open";
    new Deno.Command(opener, { args: [url] }).spawn();
    ok(`Opening ${url}`);
  } catch { ok(url); }
}

async function cmdLaw(rest: string[]) {
  const sub = rest[0];
  const tail = rest.slice(1);
  switch (sub) {
    case "jurisdictions": case "j":  return cmdLawJurisdictions(tail);
    case "list": case "ls":           return cmdLawList(tail[0], tail);
    case "search": case "s": {
      const q = tail.filter((a) => !a.startsWith("--") && !/^[a-z-]+=/.test(a))
                    // also drop the value following --country/--type/--limit
                    .filter((_a, i, arr) => {
                      const prev = i > 0 ? arr[i - 1] : "";
                      return !["--country", "--type", "--limit"].includes(prev);
                    })
                    .join(" ");
      // Simpler: re-derive against original rest, excluding flag pairs.
      const cleaned: string[] = [];
      for (let i = 0; i < tail.length; i++) {
        const a = tail[i];
        if (a.startsWith("--")) { i++; continue; } // skip flag + value
        cleaned.push(a);
      }
      return cmdLawSearch(cleaned.join(" ") || q, tail);
    }
    case "cite": case "show":         return cmdLawCite(tail[0], tail);
    case "sync":                       return cmdLawSync();
    case "open":                       return cmdLawOpen(tail[0]);
    default:
      console.log(`aa law — public case-law, statutes, and research. Zero credits, zero server.

  aa law jurisdictions                     List all jurisdictions
  aa law list <jurisdiction>               List entries in a jurisdiction
  aa law search "<query>" [--country=us]   Full-text search
                          [--type=case-law|statutes|research|clinical]
                          [--limit=10]
  aa law cite <id>                         Print a court-ready citation
                                           e.g. aa law cite belgium/penal-code-art-432
  aa law open <id>                         Open the rendered page in your browser
  aa law sync                              Refresh local cache now

Source: https://github.com/${KNOWLEDGE_REPO}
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

  aa law <subcommand>            Public case-law + statutes (FREE, no login)
                                   jurisdictions | list | search | cite | open | sync

  aa mcp install                 Wire MCP into Claude Desktop, Cursor, Continue
  aa mcp stdio                   (used by editors — don't call directly)

Docs: ${WEB_BASE}/cli
`;

async function main() {
  const [cmd, ...rest] = Deno.args;
  switch (cmd) {
    case undefined: case "help": case "-h": case "--help": console.log(HELP); return;
    case "--version": case "-v": case "version": console.log(VERSION); return;
    case "login":    return cmdLogin();
    case "logout":   return cmdLogout();
    case "whoami":   return cmdWhoami();
    case "credits":  return cmdCredits();
    case "list":     return callRouter("list",     { type: rest[0] || "evidence" }, jsonFlag(rest));
    case "search":   return callRouter("search",   { query: rest.filter((a) => !a.startsWith("--")).join(" ") }, jsonFlag(rest));
    case "timeline": return callRouter("timeline", { from: getOpt(rest, "from"), to: getOpt(rest, "to") }, jsonFlag(rest));
    case "upload": {
      const files = rest.filter((a) => !a.startsWith("--"));
      if (!files.length) fail("Usage: aa upload <file...>");
      for (const f of files) {
        const stat = await Deno.stat(f).catch(() => null);
        if (!stat) { console.error(`× ${f} not found`); continue; }
        const bytes = await Deno.readFile(f);
        const b64 = btoa(String.fromCharCode(...bytes));
        const res = await callRouter("upload", { filename: f.split("/").pop(), content_base64: b64 });
        console.log(`✓ ${f}`); if (jsonFlag(rest)) jsonOut(res);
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
      const sub = rest[0]; if (sub !== "pdf") fail("Usage: aa export pdf <report-type>");
      const type = rest[1] || "timeline";
      const out = getOpt(rest, "out") || `aa-${type}-${Date.now()}.pdf`;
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
      fail("Usage: aa mcp install | aa mcp stdio");
    }
    case "law":      return cmdLaw(rest);
    default: fail(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

main().catch((e) => fail(e?.message || String(e)));
