import { domainToASCII } from "node:url";
import {
  broadPlatformParentDomains,
  builtInParentAllowlistDomains,
  knownFalsePositiveExactDomains,
  knownJunkFalsePositiveDomains,
} from "../safety-fixtures.mjs";

const localNetworkJunkTlds = new Set(["asus", "home"]);

const infrastructureHostPrefixes = new Set([
  "api",
  "assets",
  "cdn",
  "css",
  "dns",
  "font",
  "fonts",
  "img",
  "image",
  "images",
  "js",
  "mail",
  "metrics",
  "mx",
  "ns",
  "smtp",
  "static",
  "webmail",
]);

const broadPlatformParents = new Set(broadPlatformParentDomains);
const exactFalsePositives = new Set(knownFalsePositiveExactDomains);
const junkDomains = new Set(knownJunkFalsePositiveDomains);
const parentAllowlist = new Set(builtInParentAllowlistDomains);

/**
 * One line of any list format (hosts file, adblock, dnsmasq, v2fly, plain
 * domains) to a bare host: lowercase, ASCII, no "www.", no path. Null when the
 * line holds no host worth blocking.
 */
export function normalizeDomain(rawLine) {
  const raw = String(rawLine);
  const commentIndex = raw.indexOf("#");
  let line = (commentIndex >= 0 ? raw.slice(0, commentIndex) : raw)
    .trim()
    .toLowerCase()
    .replace(/^["']|["'],?$/g, "")
    .replace(/,$/, "");

  if (!line || line === "{" || line === "}" || line === "[" || line === "]") return null;
  if (line.startsWith("!") || line.startsWith("[")) return null;

  if (line.startsWith("@@")) return null;
  if (line.startsWith("include:") || line.startsWith("regexp:") || line.startsWith("keyword:")) return null;
  if (line.startsWith("ext:")) return null;
  if (line.startsWith("domain:")) line = line.slice("domain:".length);
  if (line.startsWith("full:")) line = line.slice("full:".length);
  line = line.split("@")[0] ?? line;

  const parts = line.split(/\s+/).filter(Boolean);
  line = ["0.0.0.0", "127.0.0.1", "::1", "::", "255.255.255.255"].includes(parts[0])
    ? (parts[1] ?? "")
    : (parts[0] ?? "");

  if (line.startsWith("address=/") || line.startsWith("server=/")) line = line.split("/")[1] ?? "";
  line = line.replace(/^\|\|/, "").replace(/^\*\./, "").replace(/^\./, "");

  if (line.startsWith("http://") || line.startsWith("https://")) {
    try {
      line = new URL(line).hostname;
    } catch {
      return null;
    }
  } else {
    line = line.replace(/\.$/, "");
    for (const marker of ["^", "$", "/"]) {
      const index = line.indexOf(marker);
      if (index >= 0) line = line.slice(0, index);
    }
  }

  while (line.startsWith("www.")) line = line.slice(4);

  if (!line || line.includes("*") || line.includes(":")) return null;
  if (line === "localhost" || line.endsWith(".localhost")) return null;
  if (line.endsWith(".local") || line.endsWith(".localdomain")) return null;
  if (line.endsWith(".invalid") || line.endsWith(".test")) return null;

  // Nearly every line is already plain ASCII, and domainToASCII is the slow part.
  if (!/^[a-z0-9.-]+$/.test(line)) line = domainToASCII(line).toLowerCase();
  if (!line || line.length > 253) return null;

  const labels = line.split(".");
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return null;
    if (!/^[a-z0-9-]+$/.test(label) || label.startsWith("-") || label.endsWith("-")) return null;
  }

  const tld = labels.at(-1);
  if (!/^[a-z]{2,}$/.test(tld) && !/^xn--[a-z0-9-]+$/.test(tld)) return null;
  return line;
}

/** The host itself, then each parent, down to two labels. */
export function domainCandidates(domain) {
  const labels = domain.split(".");
  const candidates = [];
  for (let index = 0; index < labels.length - 1; index += 1) candidates.push(labels.slice(index).join("."));
  return candidates;
}

/** Whether the host, or any parent of it, is in `domains`. */
export function isCovered(domain, domains) {
  if (domains.has(domain)) return true;
  let dot = domain.indexOf(".");
  while (dot >= 0) {
    const parent = domain.slice(dot + 1);
    if (!parent.includes(".")) return false;
    if (domains.has(parent)) return true;
    dot = domain.indexOf(".", dot + 1);
  }
  return false;
}

/** Why a host must never reach the list, or null. */
export function suppressionReason(domain) {
  if (isCovered(domain, parentAllowlist)) return "trusted-platform";
  if (broadPlatformParents.has(domain)) return "broad-platform-parent";
  if (exactFalsePositives.has(domain)) return "known-false-positive";
  if (junkDomains.has(domain)) return "junk-or-infrastructure";

  const labels = domain.split(".");
  if (localNetworkJunkTlds.has(labels.at(-1))) return "local-network-suffix";

  const first = labels[0];
  if (infrastructureHostPrefixes.has(first) || /^ns\d*$/.test(first) || /^mx\d*$/.test(first)) {
    return "infrastructure-prefix";
  }
  if (domain.endsWith(".amazonaws.com") && /(analytics|metrics|tracking|mobile)/.test(domain)) {
    return "infrastructure-provider";
  }
  return null;
}
