import { readFileSync } from "node:fs";
import { mainstreamNeverBlockDomains } from "../safety-fixtures.mjs";
import { isCovered, suppressionReason } from "./domains.mjs";
import { agreementSourceIds, popularRankLimit } from "./sources.mjs";

// Endings anyone can register under ("example.sa.com"). Blocking one blocks
// every site below it, so none is ever blocked, except the few that exist only
// for adult sites.
const adultOnlySuffixes = new Set(["sex.hu", "sex.pl", "szex.hu"]);

// Hosts of people's own blogs and pages: their subdomains are separate sites.
const blogPlatforms = new Set([
  "angelfire.com",
  "deviantart.com",
  "fc2.com",
  "free.fr",
  "interia.pl",
  "itch.io",
  "jimdo.com",
  "livejournal.com",
  "mystrikingly.com",
  "narod.ru",
  "ning.com",
  "onet.pl",
  "orange.fr",
  "over-blog.com",
  "photobucket.com",
  "sapo.pt",
  "tripod.com",
  "typepad.com",
  "ucoz.ru",
  "uol.com.br",
  "webs.com",
  "weebly.com",
  "wordpress.com",
]);

// Blog hosts that stopped allowing porn. Their old blogs fill the source lists
// (161,831 Tumblr ones in November 2026), but Tumblr banned porn in 2018 and
// most are gone, so they are dropped.
const retiredPlatforms = new Set(["tumblr.com"]);

const adultWords =
  /porn|sex(?:y|e|o|u|cam|video|tube|shop|chat|toy|stor|hub|s?$|[-.])|(?:^|[-.])sex|xxx|hentai|fuck|nude|nudi|xham|xnxx|xvid|boob|milf|erot|escort|slut|bokep|naked|bdsm|fetish|pussy|blowjob|onlyfans|lesb|whore|kinky|bondage|spank|horny|orgasm|naughty|shemale|twink|nsfw|femdom|masturb|adult|explicit/;

const subdomainParentRankLimit = 10_000;
const neverBlock = new Set(mainstreamNeverBlockDomains);

const reviewedPath = new URL("../data/popular-reviewed.json", import.meta.url);
const reviewed = JSON.parse(readFileSync(reviewedPath, "utf8"));
const additions = readFileSync(new URL("../data/cornblock-additions.txt", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line && !line.startsWith("#"));
const reviewedAdult = new Set([...Object.keys(reviewed.block), ...additions]);
const reviewedNotAdult = new Set(reviewed.allow);

/** Sites reviewed as adult: blocked while they exist, even once no source lists them. */
export const reviewedAdultDomains = [...reviewedAdult];

/**
 * Decides every site the same way whichever list it came from. `sets` maps a
 * source id to its sites, `rank` a site to its place in Tranco, `suffixes` is
 * the Public Suffix List.
 */
export function createPolicy({ sets, rank, suffixes }) {
  const agreement = agreementSourceIds.map((id) => sets.get(id));
  const agreed = (domain) => agreement.every((domains) => isCovered(domain, domains));

  /** Why a site is left out, or null to keep it. */
  return function exclusionReason(domain) {
    const suppressed = suppressionReason(domain);
    if (suppressed) return suppressed;
    if (isCovered(domain, neverBlock)) return "mainstream-site";
    if (isCovered(domain, retiredPlatforms)) return "retired-platform";
    if (suffixes.has(domain) && !adultOnlySuffixes.has(domain)) return "shared-ending";
    if (isCovered(domain, reviewedNotAdult)) return "reviewed-not-adult";
    if (reviewedAdult.has(domain)) return null;

    const own = rank.get(domain);
    if (own !== undefined && own <= popularRankLimit) return agreed(domain) ? null : "popular-without-agreement";

    const parent = popularParent(domain, rank, suffixes);
    if (parent && !blogPlatforms.has(parent)) {
      const name = domain.slice(0, -parent.length - 1);
      if (!adultWords.test(name) && !agreed(domain)) return "part-of-a-mainstream-site";
    }
    return null;
  };
}

function popularParent(domain, rank, suffixes) {
  const labels = domain.split(".");
  for (let index = 1; index < labels.length - 1; index += 1) {
    const parent = labels.slice(index).join(".");
    if (suffixes.has(parent)) return null;
    const place = rank.get(parent);
    if (place !== undefined && place <= subdomainParentRankLimit) return parent;
  }
  return null;
}
