// Canonical knowledge-base client for the `aa` CLI.
//
// Reads `manifest.json`, per-collection `index.json` files, and entries from
// `antialienated/knowledge` (defaulting to canonical raw GitHub
// `https://raw.githubusercontent.com/antialienated/knowledge/main`) with
// configurable env override (`AA_KNOWLEDGE_BASE_URL` / `AA_KNOWLEDGE_FALLBACK_URL`)
// and clean HTTP redirect/HTML/status/timeout failover matching `antialienate-mcp`.

export const CANONICAL_KNOWLEDGE_REPO = "antialienated/knowledge";
export const CANONICAL_KNOWLEDGE_BRANCH = "main";
export const CANONICAL_RAW_KB_URL =
  `https://raw.githubusercontent.com/${CANONICAL_KNOWLEDGE_REPO}/${CANONICAL_KNOWLEDGE_BRANCH}`;
export const CANONICAL_WEB_KB_URL = "https://antialienate.com/knowledge";
export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
export const CATALOG_SCHEMA_VERSION = 2;

const KNOWN_KB_PREFIXES = [
  CANONICAL_RAW_KB_URL,
  CANONICAL_WEB_KB_URL,
  "https://knowledge.antialienate.com",
  "https://antialienate-knowledge.web.app",
];

const RESERVED_MANIFEST_KEYS = new Set([
  "manifest_version",
  "version",
  "repository",
  "repo",
  "license",
  "generated",
  "generated_at",
  "updated_at",
  "schemas",
  "exclusions",
  "id_format",
  "cross_link_format",
  "consumption",
  "counts",
  "indexes",
  "collections",
  "sections",
  "entries",
  "files",
  "base_url",
  "source",
  "sources",
]);

const KNOWN_SECTIONS = new Set([
  "case_law",
  "case_studies",
  "practitioners",
  "practitioners_therapists",
  "practitioners_lawyers",
  "jurisdictions",
  "evidence",
  "playbooks",
  "statutes",
  "clinical",
  "templates",
  "research",
  "posts",
  "comparative",
  "resources",
  "glossary",
]);

export type EnvLike = Record<string, string | undefined>;
export type FetchLike = typeof fetch;

export interface FetchAttempt {
  url: string;
  status: number | null;
  reason: string;
}

export class KnowledgeFetchError extends Error {
  readonly resource: string;
  readonly attempts: FetchAttempt[];

  constructor(
    message: string,
    details: { resource?: string; attempts?: FetchAttempt[] } = {},
  ) {
    super(message);
    this.name = "KnowledgeFetchError";
    this.resource = details.resource ?? "";
    this.attempts = details.attempts ?? [];
  }

  toJSON() {
    return {
      error: this.message,
      resource: this.resource,
      attempts: this.attempts,
    };
  }
}

export interface KnowledgeEntry {
  id: string;
  category: string;
  collection: string;
  path: string;
  format: "markdown" | "json";
  title?: string;
  jurisdiction?: string;
  meta?: Record<string, unknown>;
}

export interface KnowledgeCatalog {
  schema_version: number;
  fetched_at: number;
  repository: string;
  manifest_version: string | null;
  generated: string | null;
  source_url: string;
  active_base_url: string;
  fallback_used: boolean;
  counts: Record<string, number>;
  categories: string[];
  entries: KnowledgeEntry[];
}

export interface FetchResourceResult<T> {
  data: T;
  url: string;
  baseUrl: string;
  contentType: string;
  fallbackUsed: boolean;
  attempts: FetchAttempt[];
}

export interface SearchHit {
  id: string;
  category: string;
  collection: string;
  path: string;
  format: "markdown" | "json";
  title?: string;
  jurisdiction?: string;
  score: number;
  snippet: string;
}

export interface ListResult {
  kind: "category" | "jurisdiction";
  label: string;
  entries: KnowledgeEntry[];
}

/**
 * Normalize a configured base URL (trim, require http/https, strip trailing
 * `/manifest.json` and trailing slashes).
 */
export function normalizeBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) return null;
  value = value.replace(/\/manifest\.json\/?$/i, "");
  value = value.replace(/\/+$/, "");
  return value || null;
}

/**
 * Read environment variables with an optional custom override map (for tests).
 */
export function readEnv(env?: EnvLike): EnvLike {
  if (env) return env;
  return {
    AA_KNOWLEDGE_BASE_URL: Deno.env.get("AA_KNOWLEDGE_BASE_URL"),
    AA_KNOWLEDGE_FALLBACK_URL: Deno.env.get("AA_KNOWLEDGE_FALLBACK_URL"),
    AA_KNOWLEDGE_WEB: Deno.env.get("AA_KNOWLEDGE_WEB"),
    AA_KNOWLEDGE_TIMEOUT_MS: Deno.env.get("AA_KNOWLEDGE_TIMEOUT_MS"),
    KNOWLEDGE_BASE_URL: Deno.env.get("KNOWLEDGE_BASE_URL"),
    KNOWLEDGE_FALLBACK_URL: Deno.env.get("KNOWLEDGE_FALLBACK_URL"),
    KNOWLEDGE_FETCH_TIMEOUT_MS: Deno.env.get("KNOWLEDGE_FETCH_TIMEOUT_MS"),
  };
}

/**
 * Resolve ordered, deduplicated knowledge-base base URLs from environment.
 *
 * - Primary: `AA_KNOWLEDGE_BASE_URL` (or `KNOWLEDGE_BASE_URL`) -> defaults to
 *   canonical `https://raw.githubusercontent.com/antialienated/knowledge/main`.
 * - Fallback(s): `AA_KNOWLEDGE_FALLBACK_URL` (or `KNOWLEDGE_FALLBACK_URL`,
 *   comma-separated allowed) -> if omitted and primary differs from canonical,
 *   automatically appends canonical raw GitHub as failover.
 */
export function resolveKnowledgeBaseUrls(env?: EnvLike): string[] {
  const e = readEnv(env);
  const urls: string[] = [];
  const primary = normalizeBaseUrl(e.AA_KNOWLEDGE_BASE_URL) ??
    normalizeBaseUrl(e.KNOWLEDGE_BASE_URL) ??
    CANONICAL_RAW_KB_URL;
  urls.push(primary);

  const rawFallback = (e.AA_KNOWLEDGE_FALLBACK_URL ?? e.KNOWLEDGE_FALLBACK_URL ?? "").trim();
  if (rawFallback) {
    for (const part of rawFallback.split(",")) {
      const normalized = normalizeBaseUrl(part);
      if (normalized && !urls.includes(normalized)) urls.push(normalized);
    }
  } else if (!urls.includes(CANONICAL_RAW_KB_URL)) {
    urls.push(CANONICAL_RAW_KB_URL);
  }

  return urls;
}

/**
 * Resolve the rendered knowledge web base URL (defaults to `https://antialienate.com/knowledge`).
 */
export function resolveKnowledgeWebUrl(env?: EnvLike): string {
  const e = readEnv(env);
  return normalizeBaseUrl(e.AA_KNOWLEDGE_WEB) ?? CANONICAL_WEB_KB_URL;
}

/**
 * Resolve fetch timeout in milliseconds.
 */
export function resolveFetchTimeoutMs(env?: EnvLike, fallbackMs = DEFAULT_FETCH_TIMEOUT_MS): number {
  const e = readEnv(env);
  const raw = e.AA_KNOWLEDGE_TIMEOUT_MS ?? e.KNOWLEDGE_FETCH_TIMEOUT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackMs;
}

/**
 * Normalize a collection identifier (e.g. `case-law` -> `case_law`).
 */
export function normalizeCollectionKey(name: unknown): string {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

/**
 * Convert a collection key or path prefix to its canonical hyphenated category name.
 */
export function toCategoryName(collectionOrPath: string): string {
  const col = normalizeCollectionKey(collectionOrPath);
  if (col === "practitioners_therapists" || col === "practitioners_lawyers") {
    return "practitioners";
  }
  if (col === "evidence_pages") return "evidence";
  return col.replace(/_/g, "-");
}

/**
 * Check if a collection key matches a user-provided `--type` filter.
 */
export function matchesCollectionFilter(collectionKey: string, requestedType?: string): boolean {
  const filter = normalizeCollectionKey(requestedType);
  if (!filter || filter === "all") return true;
  const col = normalizeCollectionKey(collectionKey);
  if (col === filter) return true;
  if (filter === "practitioners" && col.startsWith("practitioners_")) return true;
  if (filter === "evidence" && col === "evidence_pages") return true;
  return false;
}

/**
 * Validate and extract a safe relative path (JSON or Markdown) from a raw path
 * or an allowed knowledge-base URL. Rejects path traversal and disallowed hosts.
 */
export function parseKnowledgePath(
  input: unknown,
  allowedBaseUrls: string[] = [],
): { relativePath: string; format: "json" | "markdown" } | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  let relativePath: string | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    const prefixes = [
      ...allowedBaseUrls.map((u) => normalizeBaseUrl(u)).filter((u): u is string => Boolean(u)),
      ...KNOWN_KB_PREFIXES,
    ];
    for (const prefix of prefixes) {
      if (trimmed.startsWith(`${prefix}/`)) {
        relativePath = trimmed.slice(prefix.length + 1);
        break;
      }
    }
    if (relativePath === null) return null;
  } else {
    if (trimmed.startsWith("//") || trimmed.includes("://")) return null;
    relativePath = trimmed.replace(/^\/+/, "");
  }

  if (!relativePath || /[?#\\]/.test(relativePath)) return null;

  const segments = relativePath.split("/");
  if (
    segments.some(
      (seg) => !seg || seg === "." || seg === ".." || !/^[A-Za-z0-9._-]+$/.test(seg),
    )
  ) {
    return null;
  }

  const lower = relativePath.toLowerCase();
  if (lower.endsWith(".json")) return { relativePath, format: "json" };
  if (lower.endsWith(".md")) return { relativePath, format: "markdown" };
  return null;
}

function isHtmlContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  return ct.includes("text/html") || ct.includes("application/xhtml");
}

function looksLikeHtml(text: string): boolean {
  const sample = text.trimStart().slice(0, 256).toLowerCase();
  return (
    sample.startsWith("<!doctype html") ||
    sample.startsWith("<html") ||
    sample.startsWith("<head") ||
    sample.startsWith("<body") ||
    (sample.startsWith("<!--") && sample.includes("<html"))
  );
}

async function fetchSingleUrl<T>(
  url: string,
  options: {
    expect: "json" | "markdown";
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    userAgent?: string;
  },
): Promise<{ ok: true; data: T; url: string; contentType: string } | { ok: false; attempt: FetchAttempt }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let response: Response;
  try {
    const headers: Record<string, string> = {
      Accept: options.expect === "json"
        ? "application/json, text/plain;q=0.9"
        : "text/markdown, text/plain;q=0.9",
    };
    if (options.userAgent) headers["User-Agent"] = options.userAgent;

    response = await fetchImpl(url, {
      redirect: "manual",
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    const msg = err instanceof Error ? err.message : String(err);
    const reason = name === "AbortError" ? `Request timed out after ${timeoutMs}ms` : msg;
    return { ok: false, attempt: { url, status: null, reason } };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }

  const status = response.status;
  if (status >= 300 && status < 400) {
    const location = response.headers.get("location") ?? "";
    const reason = location ? `HTTP ${status} redirect to ${location}` : `HTTP ${status} redirect`;
    // Cancel body to avoid leaking HTTP resources in Deno.
    await response.body?.cancel().catch(() => {});
    return { ok: false, attempt: { url, status, reason } };
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, attempt: { url, status, reason: `HTTP ${status}` } };
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (isHtmlContentType(contentType)) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      attempt: { url, status, reason: `Unexpected HTML response (${contentType})` },
    };
  }

  let text: string;
  try {
    text = await response.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      attempt: { url, status, reason: `Failed reading response body: ${msg}` },
    };
  }

  if (looksLikeHtml(text)) {
    return {
      ok: false,
      attempt: { url, status, reason: "Unexpected HTML error page body" },
    };
  }

  if (options.expect === "json") {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, attempt: { url, status, reason: "Invalid JSON response" } };
    }
    if (data === null || typeof data !== "object") {
      return {
        ok: false,
        attempt: { url, status, reason: "Expected JSON object or array" },
      };
    }
    return { ok: true, data: data as T, url, contentType: contentType || "application/json" };
  }

  return { ok: true, data: text as unknown as T, url, contentType: contentType || "text/markdown" };
}

/**
 * Fetch a knowledge-base resource across primary and fallback base URLs.
 */
export async function fetchKnowledgeResource<T = unknown>(
  relativePath: string,
  options: {
    baseUrls: string[];
    preferredBaseUrl?: string | null;
    expect?: "json" | "markdown";
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    userAgent?: string;
  },
): Promise<FetchResourceResult<T>> {
  const orderedBases: string[] = [];
  if (options.preferredBaseUrl) orderedBases.push(options.preferredBaseUrl);
  for (const base of options.baseUrls) {
    if (!orderedBases.includes(base)) orderedBases.push(base);
  }

  const attempts: FetchAttempt[] = [];
  for (const baseUrl of orderedBases) {
    const url = `${baseUrl}/${relativePath}`;
    const result = await fetchSingleUrl<T>(url, {
      expect: options.expect ?? "json",
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      userAgent: options.userAgent,
    });
    if (result.ok) {
      return {
        data: result.data,
        url: result.url,
        baseUrl,
        contentType: result.contentType,
        fallbackUsed: baseUrl !== options.baseUrls[0],
        attempts,
      };
    }
    attempts.push(result.attempt);
  }

  const summary = attempts.map((a) => `${a.url} (${a.reason})`).join("; ");
  throw new KnowledgeFetchError(
    `Failed to load ${relativePath} from all knowledge sources: ${summary}`,
    { resource: relativePath, attempts },
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function inferCollectionFromEntry(entry: Record<string, unknown>): string {
  const explicit = asString(entry.collection) ?? asString(entry.section) ?? asString(entry.type);
  if (explicit) return normalizeCollectionKey(explicit);
  const pathVal = String(entry.path ?? entry.json_url ?? entry.md_url ?? "");
  const clean = pathVal.replace(/^https?:\/\/[^/]+\//i, "").replace(/^\/+/, "");
  const segments = clean.split("/");
  if (segments[0] === "knowledge" && segments[1]) {
    const candidate = normalizeCollectionKey(segments[1]);
    if (KNOWN_SECTIONS.has(candidate)) return candidate;
  }
  if (segments[0] === "practitioners" && segments[1]) {
    return normalizeCollectionKey(`practitioners_${segments[1]}`);
  }
  if (segments[0]) {
    const candidate = normalizeCollectionKey(segments[0]);
    if (KNOWN_SECTIONS.has(candidate)) return candidate;
  }
  return "general";
}

export interface ManifestCollectionBucket {
  entries: Record<string, unknown>[];
  indexRefs: string[];
}

/**
 * Extract all collections (inline entries and/or remote index references) from
 * `manifest.json` (both v1.1 flat layout and legacy/nested formats).
 */
export function extractManifestCollections(
  manifest: Record<string, unknown>,
): Map<string, ManifestCollectionBucket> {
  const collections = new Map<string, ManifestCollectionBucket>();

  const ensure = (rawKey: string): ManifestCollectionBucket => {
    const key = normalizeCollectionKey(rawKey);
    let bucket = collections.get(key);
    if (!bucket) {
      bucket = { entries: [], indexRefs: [] };
      collections.set(key, bucket);
    }
    return bucket;
  };

  const addIndexRef = (rawKey: string, ref: unknown) => {
    const s = asString(ref);
    if (!s) return;
    const bucket = ensure(rawKey);
    if (!bucket.indexRefs.includes(s)) bucket.indexRefs.push(s);
  };

  const addEntries = (rawKey: string, arr: unknown) => {
    if (!Array.isArray(arr) || !arr.length) return;
    const bucket = ensure(rawKey);
    for (const item of arr) {
      const rec = asRecord(item);
      if (rec) bucket.entries.push(rec);
    }
  };

  const indexes = asRecord(manifest.indexes);
  if (indexes) {
    for (const [key, val] of Object.entries(indexes)) {
      if (typeof val === "string") {
        addIndexRef(key, val);
      } else {
        const rec = asRecord(val);
        if (rec) addIndexRef(key, rec.index ?? rec.index_url ?? rec.url ?? rec.path);
      }
    }
  }

  for (const containerKey of ["collections", "sections"]) {
    const container = asRecord(manifest[containerKey]);
    if (!container) continue;
    for (const [key, val] of Object.entries(container)) {
      if (Array.isArray(val)) {
        addEntries(key, val);
      } else {
        const rec = asRecord(val);
        if (rec) {
          addEntries(key, rec.entries ?? rec.items ?? rec.files);
          addIndexRef(key, rec.index ?? rec.index_url ?? rec.url ?? rec.path);
        }
      }
    }
  }

  for (const [key, val] of Object.entries(manifest)) {
    if (RESERVED_MANIFEST_KEYS.has(key)) continue;
    if (Array.isArray(val)) {
      addEntries(key, val);
    } else {
      const rec = asRecord(val);
      if (rec) {
        if (Array.isArray(rec.entries) || Array.isArray(rec.items) || Array.isArray(rec.files)) {
          addEntries(key, rec.entries ?? rec.items ?? rec.files);
        }
        if (typeof rec.index === "string" || typeof rec.index_url === "string") {
          addIndexRef(key, rec.index ?? rec.index_url);
        }
      }
    }
  }

  for (const flatKey of ["entries", "files"]) {
    const arr = manifest[flatKey];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const rec = asRecord(item);
      if (rec) addEntries(inferCollectionFromEntry(rec), [rec]);
    }
  }

  return collections;
}

/**
 * Flatten an index JSON document into an array of entry objects.
 * Supports top-level arrays, `{ cases: [...] }`, `{ countries: [...] }`,
 * `{ entries: [...] }`, and nested maps such as `{ jurisdictions: { algeria: [...] } }`.
 */
export function flattenIndexEntries(idx: unknown): Record<string, unknown>[] {
  if (Array.isArray(idx)) {
    return idx.map(asRecord).filter((r): r is Record<string, unknown> => r !== null);
  }
  const obj = asRecord(idx);
  if (!obj) return [];

  const entries: Record<string, unknown>[] = [];
  for (const val of Object.values(obj)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        const rec = asRecord(item);
        if (rec) entries.push(rec);
      }
    } else {
      const nestedObj = asRecord(val);
      if (!nestedObj) continue;
      for (const nestedVal of Object.values(nestedObj)) {
        if (!Array.isArray(nestedVal)) continue;
        for (const item of nestedVal) {
          const rec = asRecord(item);
          if (rec) entries.push(rec);
        }
      }
    }
  }
  return entries;
}

/**
 * Derive a safe relative path (`.md` or `.json`) for a manifest or index entry.
 */
export function deriveEntryPath(
  entry: Record<string, unknown>,
  collectionKey: string,
  allowedBaseUrls: string[] = [],
): string | null {
  const candidates = [entry.path, entry.md_path, entry.json_path, entry.md_url, entry.json_url];
  for (const candidate of candidates) {
    const parsed = parseKnowledgePath(candidate, allowedBaseUrls);
    if (parsed) return parsed.relativePath;
  }

  const col = normalizeCollectionKey(collectionKey);
  const category = toCategoryName(col);

  if (col === "case_law") {
    const jur = asString(entry.jurisdiction);
    const slugVal = asString(entry.slug) ?? asString(entry.id);
    if (jur && slugVal) {
      const candidate = `case-law/${jur}/${slugVal}.md`;
      return parseKnowledgePath(candidate, allowedBaseUrls)?.relativePath ?? null;
    }
  }

  if (col === "jurisdictions") {
    const id = asString(entry.id) ?? asString(entry.slug);
    if (id) {
      const candidate = `jurisdictions/${id}.md`;
      return parseKnowledgePath(candidate, allowedBaseUrls)?.relativePath ?? null;
    }
  }

  const id = asString(entry.id) ?? asString(entry.slug);
  if (id && category) {
    const candidate = `${category}/${id}.md`;
    const parsed = parseKnowledgePath(candidate, allowedBaseUrls);
    if (parsed) return parsed.relativePath;
  }

  const htmlUrl = asString(entry.html_url);
  if (htmlUrl) {
    const prefixes = [
      ...allowedBaseUrls.map((u) => normalizeBaseUrl(u)).filter((u): u is string => Boolean(u)),
      ...KNOWN_KB_PREFIXES,
    ];
    for (const prefix of prefixes) {
      if (htmlUrl.startsWith(`${prefix}/`)) {
        const rel = htmlUrl.slice(prefix.length + 1).replace(/\/+$/, "");
        if (rel) {
          const parsed = parseKnowledgePath(`${rel}.md`, allowedBaseUrls);
          if (parsed) return parsed.relativePath;
        }
      }
    }
  }

  return null;
}

/**
 * Compute a stable human-friendly entry ID from a repo-relative path.
 *   `case-law/belgium/penal-code-art-432.md` -> `belgium/penal-code-art-432`
 *   `jurisdictions/kenya.md`                 -> `kenya`
 *   `playbooks/accused-of-alienation.md`     -> `accused-of-alienation`
 *   `practitioners/therapists/africa.json`   -> `therapists/africa`
 */
export function entrySlug(path: string): string {
  return path.replace(/^[^/]+\//, "").replace(/\.(md|json)$/i, "");
}

/**
 * Compute the canonical rendered web URL for an entry path.
 */
export function entryWebUrl(path: string, webBase = CANONICAL_WEB_KB_URL): string {
  const cleanBase = normalizeBaseUrl(webBase) ?? CANONICAL_WEB_KB_URL;
  const cleanPath = path
    .replace(/\/README\.md$/i, "")
    .replace(/\.(md|json)$/i, "");
  return `${cleanBase}/${cleanPath}/`;
}

/**
 * Compute the canonical GitHub blob URL for an entry path.
 */
export function entryGitHubUrl(
  path: string,
  repo = CANONICAL_KNOWLEDGE_REPO,
  branch = CANONICAL_KNOWLEDGE_BRANCH,
): string {
  return `https://github.com/${repo}/blob/${branch}/${path}`;
}

function getExclusions(manifest: Record<string, unknown>): {
  directories: string[];
  statuses: Set<string>;
} {
  const excl = asRecord(manifest.exclusions);
  const dirs = Array.isArray(excl?.directories)
    ? excl.directories.filter((d): d is string => typeof d === "string" && d.trim().length > 0)
    : ["quarantine/", "review-queue/"];
  const statuses = new Set(
    (Array.isArray(excl?.frontmatter_status) ? excl.frontmatter_status : ["quarantined"])
      .filter((s): s is string => typeof s === "string")
      .map((s) => s.toLowerCase()),
  );
  return { directories: dirs, statuses };
}

function normalizeEntry(
  raw: Record<string, unknown>,
  collectionKey: string,
  allowedBaseUrls: string[],
  exclusions: { directories: string[]; statuses: Set<string> },
): KnowledgeEntry | null {
  const status = asString(raw.status)?.toLowerCase();
  if (status && exclusions.statuses.has(status)) return null;

  const path = deriveEntryPath(raw, collectionKey, allowedBaseUrls);
  if (!path) return null;

  const lowerPath = path.toLowerCase();
  if (exclusions.directories.some((dir) => lowerPath.startsWith(dir.toLowerCase()))) {
    return null;
  }

  const topDir = path.split("/")[0];
  const category = topDir ? topDir.toLowerCase() : toCategoryName(collectionKey);
  const format: "markdown" | "json" = lowerPath.endsWith(".json") ? "json" : "markdown";
  const title = asString(raw.title) ?? asString(raw.caption) ?? asString(raw.country) ?? asString(raw.name);

  let jurisdiction = asString(raw.jurisdiction)?.toLowerCase();
  if (!jurisdiction && category === "jurisdictions") {
    jurisdiction = entrySlug(path).toLowerCase();
  } else if (!jurisdiction && category === "case-law") {
    const parts = path.split("/");
    if (parts.length >= 3) jurisdiction = parts[1].toLowerCase();
  } else if (!jurisdiction) {
    jurisdiction = (asString(raw.jurisdiction_code) ?? asString(raw.country_code) ?? asString(raw.country))?.toLowerCase();
  }

  const entry: KnowledgeEntry = {
    id: entrySlug(path),
    category,
    collection: normalizeCollectionKey(collectionKey),
    path,
    format,
  };
  if (title) entry.title = title;
  if (jurisdiction) entry.jurisdiction = jurisdiction;
  entry.meta = raw;
  return entry;
}

/**
 * Load `manifest.json` and all referenced per-collection `index.json` files
 * into a unified, deduplicated `KnowledgeCatalog`.
 */
export async function fetchKnowledgeCatalog(
  options: {
    env?: EnvLike;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    userAgent?: string;
  } = {},
): Promise<KnowledgeCatalog> {
  const baseUrls = resolveKnowledgeBaseUrls(options.env);
  const timeoutMs = options.timeoutMs ?? resolveFetchTimeoutMs(options.env);
  const fetchImpl = options.fetchImpl ?? fetch;

  const manifestRes = await fetchKnowledgeResource<Record<string, unknown>>("manifest.json", {
    baseUrls,
    expect: "json",
    fetchImpl,
    timeoutMs,
    userAgent: options.userAgent,
  });

  if (Array.isArray(manifestRes.data)) {
    throw new KnowledgeFetchError("manifest.json must be a JSON object", {
      resource: "manifest.json",
      attempts: [{ url: manifestRes.url, status: 200, reason: "Manifest root was a JSON array" }],
    });
  }

  const manifest = manifestRes.data;
  const collections = extractManifestCollections(manifest);
  const exclusions = getExclusions(manifest);

  let totalIndexRefs = 0;
  let successfulIndexLoads = 0;
  let totalInlineEntries = 0;
  let lastIndexError: unknown = null;

  const rawPerCollection = await Promise.all(
    [...collections.entries()].map(async ([collectionKey, bucket]) => {
      const collected: Record<string, unknown>[] = [...bucket.entries];
      totalInlineEntries += bucket.entries.length;

      for (const ref of bucket.indexRefs) {
        const parsed = parseKnowledgePath(ref, baseUrls);
        if (!parsed) continue;
        totalIndexRefs += 1;
        try {
          const idxRes = await fetchKnowledgeResource<unknown>(parsed.relativePath, {
            baseUrls,
            preferredBaseUrl: manifestRes.baseUrl,
            expect: "json",
            fetchImpl,
            timeoutMs,
            userAgent: options.userAgent,
          });
          successfulIndexLoads += 1;
          collected.push(...flattenIndexEntries(idxRes.data));
        } catch (err) {
          lastIndexError = err;
        }
      }

      return { collectionKey, collected };
    }),
  );

  if (
    totalIndexRefs > 0 &&
    successfulIndexLoads === 0 &&
    totalInlineEntries === 0 &&
    lastIndexError
  ) {
    throw lastIndexError;
  }

  const seenPaths = new Set<string>();
  const entries: KnowledgeEntry[] = [];
  const counts: Record<string, number> = {};
  const categorySet = new Set<string>();

  for (const { collectionKey, collected } of rawPerCollection) {
    for (const raw of collected) {
      const entry = normalizeEntry(raw, collectionKey, baseUrls, exclusions);
      if (!entry) continue;
      const key = entry.path.toLowerCase();
      if (seenPaths.has(key)) continue;
      seenPaths.add(key);
      entries.push(entry);
      categorySet.add(entry.category);
      counts[entry.category] = (counts[entry.category] ?? 0) + 1;
    }
  }

  entries.sort((a, b) => a.path.localeCompare(b.path));

  const repo = asString(manifest.repository) ?? CANONICAL_KNOWLEDGE_REPO;
  const manifestVersion = asString(manifest.manifest_version) ?? null;
  const generated = asString(manifest.generated) ?? asString(manifest.generated_at) ?? null;

  return {
    schema_version: CATALOG_SCHEMA_VERSION,
    fetched_at: Date.now(),
    repository: repo,
    manifest_version: manifestVersion,
    generated,
    source_url: manifestRes.url,
    active_base_url: manifestRes.baseUrl,
    fallback_used: manifestRes.fallbackUsed,
    counts,
    categories: [...categorySet].sort(),
    entries,
  };
}

/**
 * Fetch the full text content of a knowledge entry (Markdown or JSON).
 */
export async function fetchEntryContent(
  entryPath: string,
  options: {
    env?: EnvLike;
    preferredBaseUrl?: string | null;
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    userAgent?: string;
  } = {},
): Promise<{
  path: string;
  format: "markdown" | "json";
  url: string;
  baseUrl: string;
  fallbackUsed: boolean;
  body: string;
  data?: unknown;
}> {
  const baseUrls = resolveKnowledgeBaseUrls(options.env);
  const parsed = parseKnowledgePath(entryPath, baseUrls);
  if (!parsed) {
    throw new KnowledgeFetchError(`Invalid knowledge entry path: ${entryPath}`, {
      resource: entryPath,
    });
  }

  const timeoutMs = options.timeoutMs ?? resolveFetchTimeoutMs(options.env);
  const res = await fetchKnowledgeResource<unknown>(parsed.relativePath, {
    baseUrls,
    preferredBaseUrl: options.preferredBaseUrl ?? null,
    expect: parsed.format,
    fetchImpl: options.fetchImpl,
    timeoutMs,
    userAgent: options.userAgent,
  });

  if (parsed.format === "json") {
    return {
      path: parsed.relativePath,
      format: "json",
      url: res.url,
      baseUrl: res.baseUrl,
      fallbackUsed: res.fallbackUsed,
      body: JSON.stringify(res.data, null, 2),
      data: res.data,
    };
  }

  return {
    path: parsed.relativePath,
    format: "markdown",
    url: res.url,
    baseUrl: res.baseUrl,
    fallbackUsed: res.fallbackUsed,
    body: String(res.data),
  };
}

/**
 * List all unique jurisdictions across `jurisdictions/` and `case-law/`.
 */
export function listJurisdictions(catalog: KnowledgeCatalog): string[] {
  const set = new Set<string>();
  for (const entry of catalog.entries) {
    if (entry.category === "jurisdictions") {
      set.add(entry.id);
    } else if (entry.category === "case-law") {
      const parts = entry.path.split("/");
      if (parts.length >= 3) set.add(parts[1]);
    }
  }
  return [...set].sort();
}

/**
 * List entries by either a category/collection name (e.g. `playbooks`, `statutes`,
 * `evidence`, `case-studies`, `case-law`, `practitioners`, `jurisdictions`) OR a
 * jurisdiction name (e.g. `belgium`, `kenya`).
 */
export function listEntries(catalog: KnowledgeCatalog, target: string): ListResult {
  const normalized = normalizeCollectionKey(target);
  const knownCategories = new Set(catalog.categories.map((c) => normalizeCollectionKey(c)));
  const knownCollections = new Set(catalog.entries.map((e) => normalizeCollectionKey(e.collection)));

  const isCategoryTarget =
    knownCategories.has(normalized) ||
    knownCollections.has(normalized) ||
    normalized === "practitioners" ||
    normalized === "evidence";

  if (isCategoryTarget) {
    const entries = catalog.entries.filter(
      (e) =>
        matchesCollectionFilter(e.collection, target) ||
        matchesCollectionFilter(e.category, target),
    );
    return { kind: "category", label: toCategoryName(normalized), entries };
  }

  const jurLower = target.trim().toLowerCase();
  const entries = catalog.entries.filter((e) => {
    if (e.category === "case-law" && e.path.toLowerCase().startsWith(`case-law/${jurLower}/`)) {
      return true;
    }
    if (e.category === "jurisdictions" && e.id.toLowerCase() === jurLower) {
      return true;
    }
    if (e.jurisdiction && e.jurisdiction.toLowerCase() === jurLower) {
      return true;
    }
    return false;
  });

  return { kind: "jurisdiction", label: target, entries };
}

/**
 * Find a single entry by full path, category/slug, legacy `case-law` slug,
 * jurisdiction ID, or unique entry ID across any category.
 */
export function findEntry(catalog: KnowledgeCatalog, id: string): KnowledgeEntry | undefined {
  const clean = id.trim().replace(/^\/+|\/+$/g, "");
  if (!clean) return undefined;
  const lower = clean.toLowerCase();

  // 1. Exact path match (with or without extension)
  return (
    catalog.entries.find((e) => e.path.toLowerCase() === lower) ??
    catalog.entries.find(
      (e) => e.path.toLowerCase() === `${lower}.md` || e.path.toLowerCase() === `${lower}.json`,
    ) ??
    // 2. Legacy case-law/<id>.md shortcut (e.g. `belgium/penal-code-art-432`)
    catalog.entries.find((e) => e.path.toLowerCase() === `case-law/${lower}.md`) ??
    // 3. Jurisdictions shortcut (e.g. `kenya` -> `jurisdictions/kenya.md`)
    catalog.entries.find((e) => e.path.toLowerCase() === `jurisdictions/${lower}.md`) ??
    // 4. Exact entry ID match across any category (playbooks, statutes, evidence, case-studies, practitioners, ...)
    catalog.entries.find((e) => e.id.toLowerCase() === lower) ??
    // 5. Path suffix match
    catalog.entries.find(
      (e) =>
        e.path.toLowerCase().endsWith(`/${lower}.md`) ||
        e.path.toLowerCase().endsWith(`/${lower}.json`),
    )
  );
}

/**
 * Search the catalog across all (or filtered) categories using rich manifest/index
 * metadata, with optional content scanning for top matches.
 */
export async function searchCatalog(
  catalog: KnowledgeCatalog,
  query: string,
  options: {
    country?: string;
    type?: string;
    limit?: number;
    scanContent?: (entry: KnowledgeEntry) => Promise<string | null>;
    maxContentScans?: number;
  } = {},
): Promise<SearchHit[]> {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];

  const limit = Math.max(1, Math.min(options.limit ?? 10, 50));
  const country = options.country?.trim().toLowerCase();
  const type = options.type?.trim().toLowerCase();

  let candidates = catalog.entries;
  if (type) {
    candidates = candidates.filter(
      (e) =>
        matchesCollectionFilter(e.collection, type) ||
        matchesCollectionFilter(e.category, type),
    );
  }
  if (country) {
    candidates = candidates.filter((e) => {
      const hay = [
        e.path,
        e.jurisdiction ?? "",
        asString(e.meta?.country) ?? "",
        asString(e.meta?.country_code) ?? "",
        asString(e.meta?.jurisdiction_code) ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(country);
    });
  }

  const scored = candidates.map((entry) => {
    const primaryHay = [
      entry.id,
      entry.path,
      entry.title ?? "",
      entry.jurisdiction ?? "",
    ]
      .join(" ")
      .toLowerCase();
    const metaHay = entry.meta ? JSON.stringify(entry.meta).toLowerCase() : "";

    let score = 0;
    for (const t of tokens) {
      if (primaryHay.includes(t)) score += 3;
      else if (metaHay.includes(t)) score += 1;
    }
    return { entry, score };
  });

  scored.sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path));

  const hits: SearchHit[] = [];
  const maxScans = options.maxContentScans ?? 20;
  const toProcess = options.scanContent
    ? scored.slice(0, Math.max(maxScans, limit))
    : scored.filter((s) => s.score > 0);

  let scanned = 0;
  for (const { entry, score: baseScore } of toProcess) {
    let score = baseScore;
    let snippet = entry.title ?? "";

    if (options.scanContent && scanned < maxScans) {
      scanned += 1;
      const body = await options.scanContent(entry).catch(() => null);
      if (body) {
        const lower = body.toLowerCase();
        for (const t of tokens) {
          const occ = lower.split(t).length - 1;
          score += Math.min(occ, 10);
        }
        for (const t of tokens) {
          const idx = lower.indexOf(t);
          if (idx >= 0) {
            const start = Math.max(0, idx - 60);
            snippet = body
              .slice(start, Math.min(body.length, idx + 120))
              .replace(/\s+/g, " ")
              .trim();
            break;
          }
        }
      }
    }

    if (score <= 0) continue;
    hits.push({
      id: entry.id,
      category: entry.category,
      collection: entry.collection,
      path: entry.path,
      format: entry.format,
      title: entry.title,
      jurisdiction: entry.jurisdiction,
      score,
      snippet,
    });
  }

  hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return hits.slice(0, limit);
}

/**
 * Format a JSON entry (e.g., case study or practitioner file) for human-readable
 * terminal output in `aa law cite`.
 */
export function formatJsonEntryForDisplay(entry: KnowledgeEntry, data: unknown): string {
  const rec = asRecord(data);
  if (!rec) return JSON.stringify(data, null, 2);

  const lines: string[] = [];
  const heading = asString(rec.caption) ?? asString(rec.title) ?? asString(rec.country) ?? entry.id;
  lines.push(`# ${heading}`);
  lines.push("");

  const fields: [string, unknown][] = [
    ["Category", entry.category],
    ["Court", rec.court],
    ["Decision date", rec.decision_date],
    ["Citation", rec.neutral_citation ?? rec.ecli],
    ["Jurisdiction", rec.jurisdiction_code ?? rec.country ?? entry.jurisdiction],
    ["Panel", rec.panel],
    ["Type", rec.type],
    ["License", rec.license],
  ];
  for (const [label, val] of fields) {
    const s = asString(val);
    if (s) lines.push(`${label}: ${s}`);
  }

  const summary =
    asString(rec.summary) ??
    asString(rec.holding) ??
    asString(rec.jurisdictional_context) ??
    asString(rec.significance);
  if (summary) {
    lines.push("");
    lines.push(summary);
  }

  if (Array.isArray(rec.entries)) {
    lines.push("");
    lines.push(`Entries: ${rec.entries.length}`);
  }

  lines.push("");
  lines.push(JSON.stringify(rec, null, 2));
  return lines.join("\n");
}
