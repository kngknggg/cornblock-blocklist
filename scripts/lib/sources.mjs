// Where the list comes from.
//
// `starter` sources may ship inside the app. `full` sources are GPL-3.0: their
// sites go only into the full list, which phones download and which is
// published with the same licence. Nothing from them is bundled in the app.
// They are also the second opinion on every popular site, in both lists.

const stevenBlack = [
  ["bigdargon", "MIT"],
  ["brijrajparmar27", "CC BY 4.0"],
  ["clefspeare13", "MIT"],
  ["sinfonietta", "MIT"],
  ["sinfonietta-snuff", "MIT"],
  ["tiuxo", "CC BY 4.0"],
].map(([id, license]) => ({
  id: `stevenblack-${id}`,
  name: `StevenBlack porn/${id}`,
  tier: "starter",
  url: `https://raw.githubusercontent.com/StevenBlack/hosts/master/extensions/porn/${id}/hosts`,
  homepage: "https://github.com/StevenBlack/hosts",
  license,
}));

export const sources = [
  {
    // The 975,773 sites every app up to 1.5 shipped, plus Block List Project's
    // last adult list (Unlicense) before that project was archived in July 2026.
    // Frozen: it is checked again on every build but never fetched.
    id: "base",
    name: "Cornblock base list",
    tier: "starter",
    file: "data/base-domains.txt.gz",
    homepage: "https://github.com/blocklistproject/Lists",
    license:
      "Block List Project (Unlicense), ShadowWhisperer (Unlicense), StevenBlack (MIT, CC BY 4.0), hostsVN (MIT), v2fly (MIT), 4skinSkywalker Anti-Porn-HOSTS-File (MIT), PornAway (MIT)",
  },
  {
    id: "additions",
    name: "Cornblock additions",
    tier: "starter",
    file: "data/cornblock-additions.txt",
    homepage: "https://github.com/kngknggg/cornblock-blocklist",
    license: "Cornblock's own",
  },
  ...stevenBlack,
  {
    id: "shadowwhisperer",
    name: "ShadowWhisperer Adult",
    tier: "starter",
    url: "https://raw.githubusercontent.com/ShadowWhisperer/BlockLists/master/RAW/Adult",
    homepage: "https://github.com/ShadowWhisperer/BlockLists",
    license: "Unlicense",
  },
  {
    id: "v2fly",
    name: "v2fly domain-list-community category-porn",
    tier: "starter",
    format: "v2fly",
    url: "https://raw.githubusercontent.com/v2fly/domain-list-community/master/data/category-porn",
    homepage: "https://github.com/v2fly/domain-list-community",
    license: "MIT",
  },
  {
    id: "hostsvn",
    name: "hostsVN Adult",
    tier: "starter",
    url: "https://raw.githubusercontent.com/bigdargon/hostsVN/master/extensions/adult/hosts",
    homepage: "https://github.com/bigdargon/hostsVN",
    license: "MIT",
  },
  {
    id: "oisd",
    name: "OISD NSFW",
    tier: "full",
    url: "https://nsfw.oisd.nl/domainswild2",
    homepage: "https://oisd.nl",
    license: "GPL-3.0",
    minimumDomains: 300_000,
  },
  {
    id: "hagezi",
    name: "HaGeZi NSFW",
    tier: "full",
    url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/nsfw-onlydomains.txt",
    homepage: "https://github.com/hagezi/dns-blocklists",
    license: "GPL-3.0",
    minimumDomains: 40_000,
  },
];

/** The two that must agree before a popular site is blocked without a review. */
export const agreementSourceIds = ["oisd", "hagezi"];

export const popularitySource = {
  id: "tranco",
  name: "Tranco top sites",
  url: "https://tranco-list.eu/top-1m.csv.zip",
  homepage: "https://tranco-list.eu",
};

export const publicSuffixSource = {
  id: "public-suffixes",
  name: "Public Suffix List",
  url: "https://publicsuffix.org/list/public_suffix_list.dat",
  homepage: "https://publicsuffix.org",
};

/** Sites this popular need both agreement sources, or a review. */
export const popularRankLimit = 100_000;
