import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  expectedAbsentDomains,
  expectedAbsentDomainSuffixes,
  expectedBlockedDomains,
  expectedClearDomains,
  userReportedAdultDomains,
} from "./safety-fixtures.mjs";
import { checkDomains } from "./lib/dns.mjs";
import { domainCandidates, isCovered, normalizeDomain } from "./lib/domains.mjs";
import { encodeDomains, openList } from "./lib/format.mjs";
import { createPolicy, reviewedAdultDomains } from "./lib/policy.mjs";
import { askFilters, decide } from "./lib/second-opinion.mjs";
import { popularitySource, popularRankLimit, publicSuffixSource, sources } from "./lib/sources.mjs";

// Builds both lists from the same rules:
//
//   starter  ships inside the app: permissive sources only
//   full     what phones download: the starter's sources plus OISD and HaGeZi
//
// Usage: node scripts/build.mjs [--inputs dir] [--dead file] [--previous file] [--out dir]
//
//   --inputs    read the sources from a folder (<id>.txt) instead of fetching
//   --dead      a file of dead sites from an earlier check, instead of checking
//   --previous  the last release's full.txt: well-known sites that would be
//               newly blocked or unblocked get a second opinion first
//   --out       where both lists and the report go (default: build)

const here = new URL("./", import.meta.url);
const repository = "https://github.com/kngknggg/cornblock-blocklist";
const userAgent = "cornblock-blocklist/2.0";

function parseArgs(argv) {
  const args = { inputs: null, dead: null, previous: null, out: "build" };
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index].replace(/^--/, "");
    if (!(name in args) || argv[index + 1] === undefined) throw new Error(`Unknown argument: ${argv[index]}`);
    args[name] = argv[index + 1];
  }
  return args;
}

async function fetchBytes(url, name) {
  const response = await fetch(url, { headers: { "user-agent": userAgent } });
  if (!response.ok) throw new Error(`${name} returned HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function readInput(source, inputs) {
  if (source.file) {
    const bytes = readFileSync(new URL(source.file, here));
    return (source.file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8");
  }
  if (inputs) return readFileSync(join(inputs, `${source.id}.txt`), "utf8");
  const text = (await fetchBytes(source.url, source.name)).toString("utf8");
  return source.format === "v2fly" ? expandV2fly(source, text) : text;
}

async function expandV2fly(source, text, seen = new Set()) {
  const base = source.url.slice(0, source.url.lastIndexOf("/") + 1);
  const lines = [];
  for (const line of text.split(/\r?\n/)) {
    const name = line.split("#")[0].trim().match(/^include:([a-z0-9!-]+)/)?.[1];
    if (!name) lines.push(line);
    else if (!seen.has(name)) {
      seen.add(name);
      lines.push(await expandV2fly(source, (await fetchBytes(base + name, name)).toString("utf8"), seen));
    }
  }
  return lines.join("\n");
}

async function readPopularity(inputs) {
  let csv;
  if (inputs) csv = readFileSync(join(inputs, `${popularitySource.id}.txt`), "utf8");
  else {
    const folder = mkdtempSync(join(tmpdir(), "cornblock-tranco-"));
    try {
      writeFileSync(join(folder, "top.zip"), await fetchBytes(popularitySource.url, popularitySource.name));
      csv = execFileSync("unzip", ["-p", join(folder, "top.zip")], { maxBuffer: 1 << 28 }).toString("utf8");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  const rank = new Map();
  for (const line of csv.split(/\r?\n/)) {
    const comma = line.indexOf(",");
    if (comma > 0) rank.set(line.slice(comma + 1), Number(line.slice(0, comma)));
  }
  if (rank.size < 500_000) throw new Error("The popularity list is too short to trust.");
  return rank;
}

async function readSuffixes(inputs) {
  const text = inputs
    ? readFileSync(join(inputs, `${publicSuffixSource.id}.txt`), "utf8")
    : (await fetchBytes(publicSuffixSource.url, publicSuffixSource.name)).toString("utf8");
  const suffixes = new Set();
  for (const line of text.split("\n")) {
    const rule = line.trim();
    if (rule && !rule.startsWith("//") && !rule.startsWith("!")) suffixes.add(rule.replace(/^\*\./, ""));
  }
  if (suffixes.size < 5_000) throw new Error("The Public Suffix List is too short to trust.");
  return suffixes;
}

function parseDomains(text) {
  const domains = new Set();
  for (const line of text.split("\n")) {
    const domain = normalizeDomain(line);
    if (domain) domains.add(domain);
  }
  return domains;
}

async function findDead(domains, deadFile) {
  if (deadFile) return new Set(readFileSync(deadFile, "utf8").split("\n").filter(Boolean));

  // Two resolvers must both say the name does not exist.
  const suspects = [];
  await checkDomains(domains, { resolver: "cloudflare", onResult: (domain, result) => result === "dead" && suspects.push(domain) });
  const dead = new Set();
  await checkDomains(suspects, { resolver: "google", onResult: (domain, result) => result === "dead" && dead.add(domain) });
  if (dead.size > domains.length * 0.4) throw new Error("Too many sites look dead; the check itself probably failed.");
  return dead;
}

/** Drops a site whose parent is already listed: the parent blocks it. */
function withoutCovered(domains) {
  return [...domains].filter((domain) => !domainCandidates(domain).slice(1).some((parent) => domains.has(parent)));
}

function check(name, domains, list, { mustBlock }) {
  const problems = [];
  const set = new Set(domains);
  for (const domain of mustBlock) if (!isCovered(domain, set)) problems.push(`${domain} must be blocked`);
  for (const domain of [...expectedClearDomains, ...expectedAbsentDomains]) {
    if (isCovered(domain, set)) problems.push(`${domain} must not be blocked`);
  }
  for (const domain of domains) {
    if (normalizeDomain(domain) !== domain) problems.push(`${domain} is not in its plain form`);
    if (expectedAbsentDomainSuffixes.some((suffix) => domain.endsWith(suffix))) problems.push(`${domain} is a local name`);
    if (!list.has(domain)) problems.push(`${domain} cannot be found in the packed file`);
    if (problems.length > 20) break;
  }
  if (list.count !== domains.length) problems.push(`the packed file holds ${list.count}, expected ${domains.length}`);
  if (problems.length) throw new Error(`The ${name} list failed its checks:\n- ${problems.join("\n- ")}`);
}

function writeAttribution(out, entries, totals) {
  const lines = [
    "Cornblock blocklist attribution",
    "",
    `Built by ${repository}. This list holds ${totals.starter.toLocaleString("en-US")} sites and is bundled with the app.`,
    "OISD NSFW and HaGeZi NSFW (GPL-3.0) are used only to check popular sites; no site here comes from them.",
    "",
  ];
  for (const { source, parsed } of entries) {
    if (source.tier !== "starter") continue;
    lines.push(`- ${source.name}`, `  ${source.homepage}`, `  License: ${source.license}`, `  Sites: ${parsed.size.toLocaleString("en-US")}`, "");
  }
  lines.push(`- ${popularitySource.name} (popularity only)`, `  ${popularitySource.homepage}`, "");
  lines.push(`- ${publicSuffixSource.name} (shared endings only)`, `  ${publicSuffixSource.homepage}`);
  writeFileSync(join(out, "attribution.txt"), `${lines.join("\n")}\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const builtAt = Date.now();
  const [rank, suffixes] = await Promise.all([readPopularity(args.inputs), readSuffixes(args.inputs)]);

  const entries = [];
  for (const source of sources) {
    const text = await readInput(source, args.inputs);
    const parsed = parseDomains(text);
    if (parsed.size < (source.minimumDomains ?? 1)) throw new Error(`${source.name} holds only ${parsed.size} sites.`);
    entries.push({ source, parsed, sha256: createHash("sha256").update(text).digest("hex") });
    console.log(`${source.name}: ${parsed.size.toLocaleString("en-US")}`);
  }
  // Sites reviewed as adult stay blocked while they exist, even after every
  // source has dropped them. Download only, like OISD and HaGeZi.
  entries.push({
    source: { id: "reviewed", name: "Cornblock review", tier: "full" },
    parsed: new Set(reviewedAdultDomains),
    sha256: createHash("sha256").update(reviewedAdultDomains.join("\n")).digest("hex"),
  });

  const sets = new Map(entries.map(({ source, parsed }) => [source.id, parsed]));
  const exclusionReason = createPolicy({ sets, rank, suffixes });

  const all = new Set(entries.flatMap(({ parsed }) => [...parsed]));
  const always = [...expectedBlockedDomains, ...userReportedAdultDomains].map(normalizeDomain).filter(Boolean);
  const excluded = {};
  const kept = new Set();
  for (const domain of all) {
    const reason = exclusionReason(domain);
    if (!reason) kept.add(domain);
    else (excluded[reason] ??= []).push(domain);
  }

  const dead = await findDead([...kept], args.dead);
  for (const domain of kept) if (dead.has(domain)) kept.delete(domain);
  for (const domain of always) kept.add(domain);

  // Well-known sites (Tranco top 1M) that would change since the last release
  // get a second opinion from family-safe filters before they do.
  const secondOpinion = { asked: 0, heldBack: [], keptBlocked: [] };
  if (args.previous) {
    const previous = new Set(readFileSync(args.previous, "utf8").split("\n").filter(Boolean));
    const newlyBlocked = [...kept].filter((domain) => rank.has(domain) && !always.includes(domain) && !isCovered(domain, previous));
    const newlyUnblocked = [...previous].filter((domain) => {
      if (!rank.has(domain) || isCovered(domain, kept) || dead.has(domain)) return false;
      const reason = exclusionReason(domain);
      return reason === null || reason === "popular-without-agreement";
    });
    const asked = [...newlyBlocked, ...newlyUnblocked];
    if (asked.length > 20_000) throw new Error(`${asked.length} well-known sites changed; the build itself is probably wrong.`);
    const { heldBack, keptBlocked } = decide({ newlyBlocked, newlyUnblocked, opinions: await askFilters(asked) });
    for (const domain of heldBack) kept.delete(domain);
    for (const domain of keptBlocked) kept.add(domain);
    const withRank = (domains) => domains.map((domain) => `${domain} (${rank.get(domain)})`).sort();
    Object.assign(secondOpinion, { asked: asked.length, heldBack: withRank(heldBack), keptBlocked: withRank(keptBlocked) });
    console.log(`Second opinion on ${asked.length} sites: ${heldBack.length} held back, ${keptBlocked.length} kept blocked.`);
  }

  const starterSources = entries.filter(({ source }) => source.tier === "starter").map(({ parsed }) => parsed);
  const inStarter = (domain) => starterSources.some((domains) => domains.has(domain));
  const starter = withoutCovered(new Set([...kept].filter((domain) => inStarter(domain) || always.includes(domain)))).sort();
  const full = withoutCovered(kept).sort();

  const starterBytes = encodeDomains(starter, { builtAt });
  const fullBytes = encodeDomains(full, { builtAt });
  check("starter", starter, openList(starterBytes), { mustBlock: always });
  check("full", full, openList(fullBytes), { mustBlock: [...always, ...starter.filter((_, index) => index % 997 === 0)] });

  const starterSha = createHash("sha256").update(starterBytes).digest("hex");
  mkdirSync(args.out, { recursive: true });
  writeFileSync(join(args.out, "starter.bin"), starterBytes);
  writeFileSync(
    join(args.out, "starter.json"),
    `${JSON.stringify(
      {
        schemaVersion: "cornblock-blocklist-v2",
        generator: repository,
        generatedAt: new Date(builtAt).toISOString(),
        format: "sorted 64-bit hashes, see scripts/lib/format.mjs",
        domainCount: starter.length,
        byteLength: starterBytes.length,
        sha256: starterSha,
        sources: entries
          .filter(({ source }) => source.tier === "starter")
          .map(({ source, parsed, sha256 }) => ({ name: source.name, license: source.license, domains: parsed.size, sha256 })),
      },
      null,
      2,
    )}\n`,
  );
  writeAttribution(args.out, entries, { starter: starter.length });

  writeFileSync(join(args.out, "full.bin"), fullBytes);
  writeFileSync(join(args.out, "full.txt"), `${full.join("\n")}\n`);
  writeFileSync(join(args.out, "starter.txt"), `${starter.join("\n")}\n`);
  const popularBlocked = full.filter((domain) => (rank.get(domain) ?? Infinity) <= popularRankLimit);
  writeFileSync(join(args.out, "popular.json"), JSON.stringify(Object.fromEntries(popularBlocked.map((domain) => [domain, rank.get(domain)]))));
  const report = {
    builtAt: new Date(builtAt).toISOString(),
    sources: entries.map(({ source, parsed, sha256 }) => ({ id: source.id, domains: parsed.size, sha256 })),
    all: all.size,
    excluded: Object.fromEntries(Object.entries(excluded).map(([reason, domains]) => [reason, domains.length])),
    dead: [...all].filter((domain) => dead.has(domain) && !exclusionReason(domain)).length,
    starter: { domains: starter.length, bytes: starterBytes.length, sha256: starterSha },
    full: { domains: full.length, bytes: fullBytes.length, sha256: createHash("sha256").update(fullBytes).digest("hex") },
    popularBlocked: popularBlocked.length,
    secondOpinion,
  };
  writeFileSync(join(args.out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(args.out, "excluded.json"), JSON.stringify(excluded));
  console.log(JSON.stringify(report, null, 2));
}

await main();
