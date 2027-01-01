import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { domainCandidates, isCovered, normalizeDomain, suppressionReason } from "../scripts/lib/domains.mjs";
import { encodeDomains, hashDomain, openList } from "../scripts/lib/format.mjs";
import { createPolicy } from "../scripts/lib/policy.mjs";
import { decide, parseAnswer } from "../scripts/lib/second-opinion.mjs";

describe("the packed site list", () => {
  const domains = ["pornhub.com", "xvideos.com", "a.example.net", "18comic.cc"];
  const bytes = encodeDomains(domains, { builtAt: 1_700_000_000_000 });

  it("finds every site it was built from and nothing else", () => {
    const list = openList(bytes);
    assert.equal(list.count, 4);
    assert.equal(list.builtAt, 1_700_000_000_000);
    for (const domain of domains) assert.equal(list.has(domain), true);
    for (const domain of ["pornhub.co", "ornhub.com", "example.net", ""]) assert.equal(list.has(domain), false);
  });

  // The same values as ProtectedDomainList.hash in Swift.
  it("hashes as the phone does", () => {
    assert.equal(hashDomain("pornhub.com").toString(16), "84c2f36091ab62d9");
    assert.equal(hashDomain("xn--72c9aea5fxbt3h.com").toString(16), "c8864d72b2473428");
  });

  it("refuses a cut, altered or repeated list", () => {
    assert.throws(() => openList(bytes.subarray(0, bytes.length - 8)));
    assert.throws(() => openList(Buffer.concat([bytes, Buffer.alloc(8)])));
    const swapped = Buffer.from(bytes);
    bytes.copy(swapped, 32, 40, 48);
    bytes.copy(swapped, 40, 32, 40);
    assert.throws(() => openList(swapped));
    assert.throws(() => encodeDomains(["a.com", "a.com"], { builtAt: 0 }));
  });
});

describe("reading list lines", () => {
  it("reduces every format to a bare host", () => {
    assert.equal(normalizeDomain("0.0.0.0 www.PornHub.com # x"), "pornhub.com");
    assert.equal(normalizeDomain("||Sub.XVideos.com^"), "sub.xvideos.com");
    assert.equal(normalizeDomain("https://xnxx.com/path?x=1"), "xnxx.com");
    assert.equal(normalizeDomain("domain:redtube.com @ads"), "redtube.com");
    assert.equal(normalizeDomain("*.youporn.com"), "youporn.com");
  });

  it("drops comments, exceptions, patterns and local names", () => {
    for (const line of ["! title", "# note", "@@||safe.com^", "regexp:porn.*", "localhost", "printer.local", "127.0.0.1", "com"]) {
      assert.equal(normalizeDomain(line), null);
    }
  });

  it("walks from the host to its parent, never to the ending alone", () => {
    assert.deepEqual(domainCandidates("a.b.example.com"), ["a.b.example.com", "b.example.com", "example.com"]);
    assert.equal(isCovered("a.b.example.com", new Set(["example.com"])), true);
    assert.equal(isCovered("example.com", new Set(["com"])), false);
  });

  it("never lists what the app itself needs", () => {
    for (const domain of ["cornblock.app", "api.revenuecat.com", "apps.apple.com"]) assert.notEqual(suppressionReason(domain), null);
  });
});

describe("who gets blocked", () => {
  const policy = createPolicy({
    sets: new Map([
      ["oisd", new Set(["agreed.com", "onlyoisd.com", "video.popular.com"])],
      ["hagezi", new Set(["agreed.com", "onlyhagezi.com", "video.popular.com"])],
    ]),
    rank: new Map([
      ["agreed.com", 500],
      ["onlyoisd.com", 501],
      ["onlyhagezi.com", 502],
      ["popular.com", 900],
      ["tumblr.com", 146],
      ["free.fr", 679],
      ["rare.com", 250_000],
    ]),
    suffixes: new Set(["com", "sa.com", "sex.pl", "pl"]),
  });

  it("blocks a popular site only when both lists agree", () => {
    assert.equal(policy("agreed.com"), null);
    assert.equal(policy("onlyoisd.com"), "popular-without-agreement");
    assert.equal(policy("onlyhagezi.com"), "popular-without-agreement");
    assert.equal(policy("rare.com"), null);
  });

  it("keeps a popular site that was reviewed", () => {
    assert.equal(policy("xhcdn.com"), null);
  });

  it("keeps our own additions, and leaves a reviewed bookshop alone", () => {
    assert.equal(policy("xhzone.life"), null);
    assert.equal(policy("czbooks.net"), "reviewed-not-adult");
  });

  it("never blocks an ending others register under, except adult-only ones", () => {
    assert.equal(policy("sa.com"), "shared-ending");
    assert.equal(policy("shop.sa.com"), null);
    assert.equal(policy("sex.pl"), null);
  });

  it("never blocks a mainstream site or anything under it", () => {
    for (const domain of ["xiaohongshu.com", "edith.xiaohongshu.com", "redbubble.com", "tinder.com"]) {
      assert.equal(policy(domain), "mainstream-site");
    }
  });

  it("keeps part of a mainstream site only with an adult name or agreement", () => {
    assert.equal(policy("analytics.popular.com"), "part-of-a-mainstream-site");
    assert.equal(policy("dmsext.popular.com"), "part-of-a-mainstream-site");
    assert.equal(policy("porn.popular.com"), null);
    assert.equal(policy("video.popular.com"), null);
    assert.equal(policy("someblog.free.fr"), null);
  });

  it("drops the blogs of a host that banned porn", () => {
    assert.equal(policy("pornblog.tumblr.com"), "retired-platform");
  });
});

describe("the second opinion on well-known sites", () => {
  const opinions = new Map([
    ["notadult.com", { alive: true, answered: 3, votes: 0 }],
    ["oneflag.com", { alive: true, answered: 3, votes: 1 }],
    ["noanswer.com", { alive: true, answered: 2, votes: 0 }],
    ["adult.com", { alive: true, answered: 3, votes: 3 }],
    ["gone.com", { alive: false, answered: 3, votes: 2 }],
  ]);

  it("holds back a new block no filter agrees with, and only when all three answered", () => {
    const { heldBack } = decide({ newlyBlocked: ["notadult.com", "oneflag.com", "noanswer.com"], newlyUnblocked: [], opinions });
    assert.deepEqual(heldBack, ["notadult.com"]);
  });

  it("keeps blocking a live site two filters call adult", () => {
    const { keptBlocked } = decide({ newlyBlocked: [], newlyUnblocked: ["adult.com", "oneflag.com", "gone.com"], opinions });
    assert.deepEqual(keptBlocked, ["adult.com"]);
  });

  it("reads the addresses in a DNS answer", () => {
    const answer = Buffer.from(
      "000081800001000100000000076578616d706c6503636f6d0000010001c00c000100010000012c00040a000001",
      "hex",
    );
    assert.deepEqual(parseAnswer(answer), { rcode: 0, addresses: ["10.0.0.1"] });
  });
});
