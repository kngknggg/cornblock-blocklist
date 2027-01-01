# Cornblock block list

The adult-site list behind [Cornblock](https://cornblock.app), an iPhone app
that blocks porn. It is rebuilt once a month and published as a
[release](https://github.com/kngknggg/cornblock-blocklist/releases).

## What a release holds

| File | What it is |
| --- | --- |
| `full.bin` | The full list, the one phones download |
| `full.txt` | The same list, one site per line |
| `starter.bin` | The smaller list built into the app |
| `latest.json` | Version, sizes, checksums and signatures |
| `attribution.txt` | The sources in the starter list and their licences |
| `popular.json` | Blocked sites among the world's 100,000 most visited |
| `report.json` | Counts from the build |

Each `.bin` file is every site as a 64-bit hash, sorted, behind a 32-byte
header. `scripts/lib/format.mjs` describes the bytes.

## How it is built

`scripts/build.mjs` merges the sources below and then:

- blocks a very popular site only when OISD and HaGeZi both list it, or after
  a review by hand (`scripts/data/popular-reviewed.json`,
  `scripts/data/cornblock-additions.txt`)
- never blocks a domain ending that anyone can register under, like `co.uk`
- never blocks a list of mainstream sites, or anything under them
  (`scripts/safety-fixtures.mjs`)
- drops sites that no longer exist, asked of two encrypted DNS resolvers
- drops a site when its parent domain is already listed

Well-known sites (the Tranco top 1M) that would be newly blocked or unblocked
since the last release first get a second opinion from three family-safe DNS
filters (Cloudflare, CleanBrowsing and OpenDNS): a new block none of them agrees
with is held back, and a site two of them call adult stays blocked.

`scripts/publish.mjs` then refuses to publish when the list changed by more
than 15% since the last release, or when it newly blocks one of the 10,000
most visited sites before someone has looked.

## How phones trust it

Every release is signed with an Ed25519 key. The app holds the public halves
(`scripts/data/signing-public-key.txt` and a spare) and will use a downloaded
list only when its signature checks out and it is newer than the list it has.
A list that fails either check is ignored, and the phone keeps the one it has.

Sites are checked on the phone. No browsing history leaves it.

## Sources and licences

| Source | Licence | In |
| --- | --- | --- |
| [Cornblock base list](https://github.com/blocklistproject/Lists), frozen from Block List Project, ShadowWhisperer, StevenBlack, hostsVN, v2fly, 4skinSkywalker and PornAway | Unlicense, MIT, CC BY 4.0 | both |
| [Cornblock additions](scripts/data/cornblock-additions.txt), sites we found ourselves | Cornblock's own | both |
| [StevenBlack hosts](https://github.com/StevenBlack/hosts), porn extensions | MIT, CC BY 4.0 | both |
| [ShadowWhisperer Adult](https://github.com/ShadowWhisperer/BlockLists) | Unlicense | both |
| [v2fly category-porn](https://github.com/v2fly/domain-list-community) | MIT | both |
| [hostsVN Adult](https://github.com/bigdargon/hostsVN) | MIT | both |
| [OISD NSFW](https://oisd.nl) | GPL-3.0 | full only |
| [HaGeZi NSFW](https://github.com/hagezi/dns-blocklists) | GPL-3.0 | full only |
| [Tranco](https://tranco-list.eu) | | popularity only |
| [Public Suffix List](https://publicsuffix.org) | MPL-2.0 | domain endings only |

The full list includes GPL-3.0 sources, so this repository and its releases
are GPL-3.0. Thank you to every maintainer above.

## Running it

Node 24, no packages.

```sh
node --test
node scripts/build.mjs --out build
BLOCKLIST_SIGNING_KEY=... node scripts/publish.mjs build
```

## A site is wrong

Open an issue with the site and whether it should be blocked or not.
