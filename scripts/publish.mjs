import { Buffer } from "node:buffer";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openList } from "./lib/format.mjs";

// Turns a build into a release: signs both lists and writes latest.json next to
// them. Refuses when the list moved more than a month should move it, or newly
// blocks a very popular site (APPROVE_POPULAR=true once someone has looked).
//
// Usage: BLOCKLIST_SIGNING_KEY=<base64 of the PEM> node scripts/publish.mjs <build folder> [previous folder]

const releases = "https://github.com/kngknggg/cornblock-blocklist/releases/download";
const largestChange = 0.15;
const popularHoldRank = 10_000;

/** What the full list's signature covers. Phones rebuild this exact text. */
export function signedText({ version, sha256, bytes }) {
  return `cornblock-blocklist-v1\n${version}\n${sha256}\n${bytes}\n`;
}

/** What the starter's signature covers: the three files the app bundles. */
export function starterSignedText({ version, sha256, bytes, jsonSha256, attributionSha256 }) {
  return `cornblock-starter-v1\n${version}\n${sha256}\n${bytes}\n${jsonSha256}\n${attributionSha256}\n`;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const [folder, previous] = process.argv.slice(2);
if (!folder) throw new Error("Usage: publish.mjs <build folder> [previous folder]");

const list = readFileSync(join(folder, "full.bin"));
const { count, builtAt } = openList(list);
const starter = readFileSync(join(folder, "starter.bin"));
const starterList = openList(starter);
const popular = JSON.parse(readFileSync(join(folder, "popular.json"), "utf8"));

if (previous && existsSync(join(previous, "latest.json"))) {
  const last = JSON.parse(readFileSync(join(previous, "latest.json"), "utf8"));
  const change = Math.abs(count - last.sites) / last.sites;
  if (change > largestChange) {
    throw new Error(`The list went from ${last.sites} to ${count} sites. Nothing was published.`);
  }
  const before = new Set(Object.keys(JSON.parse(readFileSync(join(previous, "popular.json"), "utf8"))));
  const added = Object.entries(popular).filter(([domain, rank]) => rank <= popularHoldRank && !before.has(domain));
  if (added.length && process.env.APPROVE_POPULAR !== "true") {
    const names = added.map(([domain, rank]) => `${domain} (${rank})`).join(", ");
    throw new Error(`Newly blocked popular sites need an OK first: ${names}. Nothing was published.`);
  }
}

const key = createPrivateKey(Buffer.from(process.env.BLOCKLIST_SIGNING_KEY ?? "", "base64"));
const publicKey = readFileSync(new URL("./data/signing-public-key.txt", import.meta.url), "utf8").trim();
if (createPublicKey(key).export({ type: "spki", format: "der" }).subarray(-32).toString("base64") !== publicKey) {
  throw new Error("The signing key is not the one the app trusts.");
}

function signText(text) {
  const signature = sign(null, Buffer.from(text), key);
  if (!verify(null, Buffer.from(text), createPublicKey(key), signature)) throw new Error("A signature does not verify.");
  return signature.toString("base64");
}

// The build time to the minute, as a number that only grows: 202612010312.
const version = Number(new Date(builtAt).toISOString().slice(0, 16).replace(/\D/g, ""));
const entry = {
  version,
  sites: count,
  bytes: list.length,
  sha256: sha256(list),
  url: `${releases}/list-${version}/full.bin`,
  // Set to true by hand to make every phone ignore the list until it is fixed.
  paused: false,
};
const starterEntry = {
  version,
  sites: starterList.count,
  bytes: starter.length,
  sha256: sha256(starter),
  jsonSha256: sha256(readFileSync(join(folder, "starter.json"))),
  attributionSha256: sha256(readFileSync(join(folder, "attribution.txt"))),
};

const latest = {
  ...entry,
  signature: signText(signedText(entry)),
  starter: { ...starterEntry, signature: signText(starterSignedText(starterEntry)) },
};
writeFileSync(join(folder, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
writeFileSync(
  join(folder, "notes.md"),
  `${count.toLocaleString("en-US")} sites in the full list, ${starterList.count.toLocaleString("en-US")} in the starter list.\n`,
);
writeFileSync(join(folder, "tag.txt"), `list-${version}\n`);
console.log(`list-${version}: ${count.toLocaleString("en-US")} sites, ${list.length.toLocaleString("en-US")} bytes`);
