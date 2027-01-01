import {
  CANONICAL_KNOWLEDGE_REPO,
  CANONICAL_RAW_KB_URL,
  CANONICAL_WEB_KB_URL,
  entryGitHubUrl,
  entrySlug,
  entryWebUrl,
  fetchEntryContent,
  fetchKnowledgeCatalog,
  fetchKnowledgeResource,
  findEntry,
  formatJsonEntryForDisplay,
  KnowledgeFetchError,
  listEntries,
  listJurisdictions,
  matchesCollectionFilter,
  normalizeBaseUrl,
  parseKnowledgePath,
  resolveKnowledgeBaseUrls,
  resolveKnowledgeWebUrl,
  searchCatalog,
} from "../src/knowledge.ts";
import { extractLawSearchQuery, getOpt, jsonFlag, VERSION } from "../src/main.ts";

// Minimal zero-dependency assertion helpers so tests run offline in any Deno version.
function assert(cond: unknown, msg?: string): asserts cond {
  if (!cond) throw new Error(msg ?? "Assertion failed");
}

function assertEquals<T>(actual: T, expected: T, msg?: string) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(`${msg ? msg + ": " : ""}expected ${b}, got ${a}`);
  }
}

async function assertRejects<E extends Error>(
  fn: () => Promise<unknown>,
  ErrorClass: new (...args: never[]) => E,
): Promise<E> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof ErrorClass) return err;
    throw new Error(`Expected ${ErrorClass.name}, got ${String(err)}`);
  }
  throw new Error(`Expected function to reject with ${ErrorClass.name}`);
}

const SAMPLE_MANIFEST = {
  manifest_version: "1.1",
  repository: "antialienated/knowledge",
  license: "CC-BY-4.0",
  generated: "2027-01-01T18:02:55Z",
  exclusions: {
    directories: ["quarantine/", "review-queue/"],
    frontmatter_status: ["quarantined"],
  },
  indexes: {
    practitioners_therapists: "https://knowledge.antialienate.com/practitioners/therapists/index.json",
    practitioners_lawyers: "https://knowledge.antialienate.com/practitioners/lawyers/index.json",
    case_studies: "https://knowledge.antialienate.com/case-studies/index.json",
    case_law: "https://knowledge.antialienate.com/case-law/index.json",
  },
  jurisdictions: [
    { id: "belgium", html_url: "https://knowledge.antialienate.com/jurisdictions/belgium/" },
    { id: "kenya", html_url: "https://knowledge.antialienate.com/jurisdictions/kenya/" },
  ],
  evidence: [
    {
      id: "alienating-tactics-as-child-abuse",
      title: "Evidence — Alienating Tactics as Child Abuse",
      path: "evidence/alienating-tactics-as-child-abuse.md",
    },
  ],
  playbooks: [
    {
      id: "accused-of-alienation",
      title: "Accused of Alienation — When You're the One Being Named",
      path: "playbooks/accused-of-alienation.md",
    },
    {
      id: "quarantined-draft",
      title: "Should Be Excluded",
      path: "quarantine/playbooks/quarantined-draft.md",
    },
    {
      id: "status-quarantined",
      title: "Also Excluded",
      path: "playbooks/status-quarantined.md",
      status: "quarantined",
    },
  ],
  statutes: [
    {
      id: "brazil-lei-12318-2010",
      title: "Brazil — Lei nº 12.318/2010 (Lei da Alienação Parental)",
      path: "statutes/brazil-lei-12318-2010.md",
    },
  ],
  clinical: [
    {
      id: "baker-eight-behavioral-manifestations-assessment-tool",
      title: "Baker's Eight Behavioural Manifestations",
      path: "clinical/baker-eight-behavioral-manifestations-assessment-tool.md",
    },
  ],
  templates: [
    {
      id: "astreintes-application",
      title: "Astreinte Application — Belgian / French / Dutch Civil Procedure",
      path: "templates/astreintes-application.md",
    },
  ],
};

const SAMPLE_CASE_LAW_INDEX = {
  type: "case-law",
  count: 2,
  jurisdictions: {
    belgium: [
      {
        jurisdiction: "belgium",
        slug: "penal-code-art-432",
        title: "Belgium Penal Code Art. 432 — Non-representation of a Minor",
        html_url: "https://knowledge.antialienate.com/case-law/belgium/penal-code-art-432/",
      },
    ],
    germany: [
      {
        jurisdiction: "germany",
        slug: "bgb-1684-umgangsrecht",
        title: "Germany BGB § 1684 — Right of Contact",
        html_url: "https://knowledge.antialienate.com/case-law/germany/bgb-1684-umgangsrecht/",
      },
    ],
  },
};

const SAMPLE_CASE_STUDIES_INDEX = {
  type: "case-study",
  cases: [
    {
      path: "case-studies/abc-v-xyz-2023-scc-online-del-6099.json",
      slug: "abc-v-xyz-2023-scc-online-del-6099",
      caption: "ABC v XYZ, 2023 SCC OnLine Del 6099",
      jurisdiction_code: "IN",
      decision_date: "2023-10-01",
      court: "High Court of Delhi (Division Bench)",
    },
  ],
};

const SAMPLE_THERAPISTS_INDEX = {
  type: "therapists",
  countries: [
    {
      path: "practitioners/therapists/africa.json",
      country: "Africa",
      country_code: "AFR",
      entries_count: 33,
    },
  ],
};

const SAMPLE_LAWYERS_INDEX = {
  type: "lawyers",
  countries: [
    {
      path: "practitioners/lawyers/belgium.json",
      country: "Belgium",
      country_code: "BE",
      entries_count: 5,
    },
  ],
};

function makeMockFetch(routes: Record<string, () => Response | Promise<Response>>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    const handler = routes[url];
    if (!handler) {
      return new Response("Not Found", { status: 404, headers: { "content-type": "text/plain" } });
    }
    return await handler();
  }) as typeof fetch;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function mdResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

Deno.test("version is bumped to 0.2.0 and canonical constants point to antialienated/knowledge", () => {
  assertEquals(VERSION, "0.2.0");
  assertEquals(CANONICAL_KNOWLEDGE_REPO, "antialienated/knowledge");
  assertEquals(
    CANONICAL_RAW_KB_URL,
    "https://raw.githubusercontent.com/antialienated/knowledge/main",
  );
  assertEquals(CANONICAL_WEB_KB_URL, "https://antialienate.com/knowledge");
});

Deno.test("resolveKnowledgeBaseUrls defaults to canonical antialienated/knowledge and honors AA_KNOWLEDGE_BASE_URL overrides", () => {
  assertEquals(resolveKnowledgeBaseUrls({}), [CANONICAL_RAW_KB_URL]);

  // Custom primary automatically appends canonical fallback and strips /manifest.json + trailing slash
  assertEquals(
    resolveKnowledgeBaseUrls({
      AA_KNOWLEDGE_BASE_URL: "https://mirror.example.org/kb/manifest.json/",
    }),
    ["https://mirror.example.org/kb", CANONICAL_RAW_KB_URL],
  );

  // Supports KNOWLEDGE_BASE_URL compatibility alias
  assertEquals(
    resolveKnowledgeBaseUrls({
      KNOWLEDGE_BASE_URL: "https://custom.example.org/knowledge/",
    }),
    ["https://custom.example.org/knowledge", CANONICAL_RAW_KB_URL],
  );

  // Custom comma-separated fallback URLs are deduplicated and normalized
  assertEquals(
    resolveKnowledgeBaseUrls({
      AA_KNOWLEDGE_BASE_URL: "https://primary.example.org/",
      AA_KNOWLEDGE_FALLBACK_URL:
        "https://secondary.example.org/, https://primary.example.org, invalid-url, https://tertiary.example.org/manifest.json",
    }),
    [
      "https://primary.example.org",
      "https://secondary.example.org",
      "https://tertiary.example.org",
    ],
  );

  // Invalid AA_KNOWLEDGE_BASE_URL falls back to canonical
  assertEquals(normalizeBaseUrl("ftp://invalid"), null);
  assertEquals(resolveKnowledgeBaseUrls({ AA_KNOWLEDGE_BASE_URL: "not-a-url" }), [
    CANONICAL_RAW_KB_URL,
  ]);
});

Deno.test("resolveKnowledgeWebUrl and entry URL helpers point to antialienate.com/knowledge", () => {
  assertEquals(resolveKnowledgeWebUrl({}), "https://antialienate.com/knowledge");
  assertEquals(
    resolveKnowledgeWebUrl({ AA_KNOWLEDGE_WEB: "https://docs.example.org/kb/" }),
    "https://docs.example.org/kb",
  );
  assertEquals(
    entryWebUrl("case-law/belgium/penal-code-art-432.md"),
    "https://antialienate.com/knowledge/case-law/belgium/penal-code-art-432/",
  );
  assertEquals(
    entryWebUrl("case-studies/abc-v-xyz-2023-scc-online-del-6099.json"),
    "https://antialienate.com/knowledge/case-studies/abc-v-xyz-2023-scc-online-del-6099/",
  );
  assertEquals(
    entryWebUrl("case-law/italy/README.md"),
    "https://antialienate.com/knowledge/case-law/italy/",
  );
  assertEquals(
    entryGitHubUrl("playbooks/accused-of-alienation.md"),
    "https://github.com/antialienated/knowledge/blob/main/playbooks/accused-of-alienation.md",
  );
});

Deno.test("parseKnowledgePath strips known prefixes and rejects unsafe paths", () => {
  assertEquals(
    parseKnowledgePath("https://knowledge.antialienate.com/case-law/index.json"),
    { relativePath: "case-law/index.json", format: "json" },
  );
  assertEquals(
    parseKnowledgePath(
      "https://raw.githubusercontent.com/antialienated/knowledge/main/playbooks/accused-of-alienation.md",
    ),
    { relativePath: "playbooks/accused-of-alienation.md", format: "markdown" },
  );
  assertEquals(
    parseKnowledgePath("https://mirror.example.org/statutes/brazil.md", [
      "https://mirror.example.org",
    ]),
    { relativePath: "statutes/brazil.md", format: "markdown" },
  );
  assertEquals(parseKnowledgePath("../etc/passwd.md"), null);
  assertEquals(parseKnowledgePath("https://evil.example.com/manifest.json"), null);
  assertEquals(parseKnowledgePath("playbooks/foo.md?raw=1"), null);
  assertEquals(parseKnowledgePath("playbooks/foo.txt"), null);
});

Deno.test("fetchKnowledgeResource fails over cleanly on 3xx redirects, 404/5xx, HTML error pages, and invalid JSON", async () => {
  const customBase = "https://broken.example.org";
  const calls: string[] = [];

  // 1. 301 redirect failover (simulates dead knowledge.antialienate.com -> 301)
  const redirectFetch = makeMockFetch({
    [`${customBase}/manifest.json`]: () => {
      calls.push("redirect");
      return new Response(null, {
        status: 301,
        headers: { location: "https://antialienate.com/knowledge" },
      });
    },
    [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => {
      calls.push("canonical");
      return jsonResponse({ manifest_version: "1.1", repository: "antialienated/knowledge" });
    },
  });

  const res1 = await fetchKnowledgeResource<Record<string, unknown>>("manifest.json", {
    baseUrls: [customBase, CANONICAL_RAW_KB_URL],
    expect: "json",
    fetchImpl: redirectFetch,
  });
  assertEquals(res1.fallbackUsed, true);
  assertEquals(res1.baseUrl, CANONICAL_RAW_KB_URL);
  assertEquals(res1.attempts.length, 1);
  assertEquals(res1.attempts[0].status, 301);
  assertEquals(calls, ["redirect", "canonical"]);

  // 2. HTML 200 error page failover
  const htmlFetch = makeMockFetch({
    [`${customBase}/playbooks/accused-of-alienation.md`]: () =>
      new Response("<!DOCTYPE html><html><body>Cloudflare 522</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    [`${CANONICAL_RAW_KB_URL}/playbooks/accused-of-alienation.md`]: () =>
      mdResponse("# Accused of Alienation"),
  });

  const res2 = await fetchKnowledgeResource<string>("playbooks/accused-of-alienation.md", {
    baseUrls: [customBase, CANONICAL_RAW_KB_URL],
    expect: "markdown",
    fetchImpl: htmlFetch,
  });
  assertEquals(res2.fallbackUsed, true);
  assertEquals(res2.data, "# Accused of Alienation");

  // 3. Invalid JSON failover
  const badJsonFetch = makeMockFetch({
    [`${customBase}/manifest.json`]: () =>
      new Response("{not-json", {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => jsonResponse({ ok: true }),
  });
  const res3 = await fetchKnowledgeResource<Record<string, unknown>>("manifest.json", {
    baseUrls: [customBase, CANONICAL_RAW_KB_URL],
    expect: "json",
    fetchImpl: badJsonFetch,
  });
  assertEquals(res3.fallbackUsed, true);
  assertEquals(res3.attempts[0].reason, "Invalid JSON response");

  // 4. All sources fail -> throws KnowledgeFetchError with attempts
  const allFailFetch = makeMockFetch({
    [`${customBase}/manifest.json`]: () => new Response("nope", { status: 522 }),
    [`${CANONICAL_RAW_KB_URL}/manifest.json`]: () => new Response("missing", { status: 404 }),
  });
  const err = await assertRejects(
    () =>
      fetchKnowledgeResource("manifest.json", {
        baseUrls: [customBase, CANONICAL_RAW_KB_URL],
        expect: "json",
        fetchImpl: allFailFetch,
      }),
    KnowledgeFetchError,
  );
  assertEquals(err.resource, "manifest.json");
  assertEquals(err.attempts.length, 2);
  assertEquals(err.attempts[0].status, 522);
  assertEquals(err.attempts[1].status, 404);
});

Deno.test("fetchKnowledgeCatalog parses all canonical categories, excludes quarantined items, and supports lookup/list/search", async () => {
  const base = CANONICAL_RAW_KB_URL;
  const mockFetch = makeMockFetch({
    [`${base}/manifest.json`]: () => jsonResponse(SAMPLE_MANIFEST),
    [`${base}/case-law/index.json`]: () => jsonResponse(SAMPLE_CASE_LAW_INDEX),
    [`${base}/case-studies/index.json`]: () => jsonResponse(SAMPLE_CASE_STUDIES_INDEX),
    [`${base}/practitioners/therapists/index.json`]: () => jsonResponse(SAMPLE_THERAPISTS_INDEX),
    [`${base}/practitioners/lawyers/index.json`]: () => jsonResponse(SAMPLE_LAWYERS_INDEX),
    [`${base}/playbooks/accused-of-alienation.md`]: () =>
      mdResponse("# Accused of Alienation\nFalse allegations happen in high-conflict custody."),
    [`${base}/case-studies/abc-v-xyz-2023-scc-online-del-6099.json`]: () =>
      jsonResponse({
        caption: "ABC v XYZ, 2023 SCC OnLine Del 6099",
        court: "High Court of Delhi (Division Bench)",
        decision_date: "2023-10-01",
        summary: "Recognised parental alienation impact on child welfare.",
      }),
  });

  const catalog = await fetchKnowledgeCatalog({ env: {}, fetchImpl: mockFetch });

  assertEquals(catalog.repository, "antialienated/knowledge");
  assertEquals(catalog.manifest_version, "1.1");
  assertEquals(catalog.active_base_url, CANONICAL_RAW_KB_URL);
  assertEquals(catalog.fallback_used, false);

  // All 9 canonical categories are present
  assertEquals(catalog.categories, [
    "case-law",
    "case-studies",
    "clinical",
    "evidence",
    "jurisdictions",
    "playbooks",
    "practitioners",
    "statutes",
    "templates",
  ]);

  // Quarantined directory and status=quarantined entries are excluded
  assert(!catalog.entries.some((e) => e.path.startsWith("quarantine/")));
  assert(!catalog.entries.some((e) => e.id === "status-quarantined"));

  // Jurisdictions list combines jurisdictions/ and case-law/
  assertEquals(listJurisdictions(catalog), ["belgium", "germany", "kenya"]);

  // listEntries works for both categories and jurisdictions
  const playbooks = listEntries(catalog, "playbooks");
  assertEquals(playbooks.kind, "category");
  assertEquals(playbooks.entries.length, 1);
  assertEquals(playbooks.entries[0].path, "playbooks/accused-of-alienation.md");

  const practitioners = listEntries(catalog, "practitioners");
  assertEquals(practitioners.kind, "category");
  assertEquals(practitioners.entries.length, 2);

  const statutes = listEntries(catalog, "statutes");
  assertEquals(statutes.kind, "category");
  assertEquals(statutes.entries[0].id, "brazil-lei-12318-2010");

  const evidence = listEntries(catalog, "evidence");
  assertEquals(evidence.kind, "category");
  assertEquals(evidence.entries[0].id, "alienating-tactics-as-child-abuse");

  const caseStudies = listEntries(catalog, "case-studies");
  assertEquals(caseStudies.kind, "category");
  assertEquals(caseStudies.entries[0].format, "json");

  const belgium = listEntries(catalog, "belgium");
  assertEquals(belgium.kind, "jurisdiction");
  assert(belgium.entries.some((e) => e.path === "case-law/belgium/penal-code-art-432.md"));
  assert(belgium.entries.some((e) => e.path === "jurisdictions/belgium.md"));

  // findEntry resolves across every category & shortcut
  assertEquals(findEntry(catalog, "belgium/penal-code-art-432")?.path, "case-law/belgium/penal-code-art-432.md");
  assertEquals(findEntry(catalog, "kenya")?.path, "jurisdictions/kenya.md");
  assertEquals(findEntry(catalog, "playbooks/accused-of-alienation")?.path, "playbooks/accused-of-alienation.md");
  assertEquals(findEntry(catalog, "accused-of-alienation")?.path, "playbooks/accused-of-alienation.md");
  assertEquals(findEntry(catalog, "brazil-lei-12318-2010")?.path, "statutes/brazil-lei-12318-2010.md");
  assertEquals(
    findEntry(catalog, "abc-v-xyz-2023-scc-online-del-6099")?.path,
    "case-studies/abc-v-xyz-2023-scc-online-del-6099.json",
  );
  assertEquals(
    findEntry(catalog, "therapists/africa")?.path,
    "practitioners/therapists/africa.json",
  );

  // searchCatalog filters by type (hyphenated or underscored) and country
  const playbookHits = await searchCatalog(catalog, "accused alienation", {
    type: "playbooks",
    scanContent: async (entry) => {
      const res = await fetchEntryContent(entry.path, { env: {}, fetchImpl: mockFetch });
      return res.body;
    },
  });
  assertEquals(playbookHits.length, 1);
  assertEquals(playbookHits[0].category, "playbooks");
  assert(playbookHits[0].snippet.includes("False allegations"));

  const caseStudyHits = await searchCatalog(catalog, "delhi", { type: "case_studies" });
  assertEquals(caseStudyHits.length, 1);
  assertEquals(caseStudyHits[0].id, "abc-v-xyz-2023-scc-online-del-6099");

  const practitionerHits = await searchCatalog(catalog, "africa", { type: "practitioners" });
  assertEquals(practitionerHits.length, 1);
  assertEquals(practitionerHits[0].path, "practitioners/therapists/africa.json");

  // fetchEntryContent handles JSON and formats cleanly for display
  const caseStudyEntry = findEntry(catalog, "abc-v-xyz-2023-scc-online-del-6099")!;
  const fetchedJson = await fetchEntryContent(caseStudyEntry.path, { env: {}, fetchImpl: mockFetch });
  assertEquals(fetchedJson.format, "json");
  const formatted = formatJsonEntryForDisplay(caseStudyEntry, fetchedJson.data);
  assert(formatted.includes("# ABC v XYZ, 2023 SCC OnLine Del 6099"));
  assert(formatted.includes("High Court of Delhi"));
});

Deno.test("AA_KNOWLEDGE_BASE_URL override loads catalog from custom host", async () => {
  const customBase = "https://staging-kb.example.org/main";
  const mockFetch = makeMockFetch({
    [`${customBase}/manifest.json`]: () =>
      jsonResponse({
        manifest_version: "1.1",
        repository: "antialienated/knowledge",
        playbooks: [
          {
            id: "staging-playbook",
            title: "Staging Playbook",
            path: "playbooks/staging-playbook.md",
          },
        ],
      }),
  });

  const catalog = await fetchKnowledgeCatalog({
    env: { AA_KNOWLEDGE_BASE_URL: `${customBase}/` },
    fetchImpl: mockFetch,
  });

  assertEquals(catalog.active_base_url, customBase);
  assertEquals(catalog.source_url, `${customBase}/manifest.json`);
  assertEquals(catalog.fallback_used, false);
  assertEquals(catalog.entries.length, 1);
  assertEquals(catalog.entries[0].id, "staging-playbook");
});

Deno.test("CLI flag and search query helpers parse options without dropping terms", () => {
  assertEquals(entrySlug("case-law/belgium/penal-code-art-432.md"), "belgium/penal-code-art-432");
  assertEquals(entrySlug("practitioners/therapists/africa.json"), "therapists/africa");
  assertEquals(matchesCollectionFilter("practitioners_therapists", "practitioners"), true);
  assertEquals(matchesCollectionFilter("case_studies", "case-studies"), true);
  assertEquals(jsonFlag(["--type=playbooks", "--json"]), true);
  assertEquals(getOpt(["--type=playbooks", "--country", "be"], "type"), "playbooks");
  assertEquals(getOpt(["--type=playbooks", "--country", "be"], "country"), "be");
  assertEquals(
    extractLawSearchQuery(["--json", "--type=playbooks", "parental", "alienation", "--limit", "5"]),
    "parental alienation",
  );
  assertEquals(
    extractLawSearchQuery(["custody", "--country", "belgium", "interference"]),
    "custody interference",
  );
});
