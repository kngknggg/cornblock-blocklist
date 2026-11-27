import { Buffer } from "node:buffer";

// A second opinion on the well-known sites a build would newly block or newly
// unblock, from three family-safe DNS filters. Each answers a site it calls
// adult with a block: Cloudflare with 0.0.0.0, OpenDNS with one of its block
// pages, CleanBrowsing by saying a name that exists does not.

const plain = "https://cloudflare-dns.com/dns-query";

const filters = {
  cloudflare: {
    url: "https://family.cloudflare-dns.com/dns-query",
    blocks: (answer) => answer.addresses.includes("0.0.0.0"),
  },
  cleanbrowsing: {
    url: "https://doh.cleanbrowsing.org/doh/adult-filter/",
    blocks: (answer, real) => answer.rcode === 3 && real.rcode === 0,
  },
  opendns: {
    url: "https://doh.familyshield.opendns.com/dns-query",
    blocks: (answer) => answer.addresses.some((address) => address.startsWith("146.112.61.")),
  },
};

function encodeQuery(domain) {
  const bytes = [0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
  for (const label of domain.split(".")) bytes.push(label.length, ...Buffer.from(label, "latin1"));
  bytes.push(0, 0, 1, 0, 1);
  return Buffer.from(bytes).toString("base64url");
}

function skipName(buffer, offset) {
  let at = offset;
  while (buffer[at] !== 0) {
    if ((buffer[at] & 0xc0) === 0xc0) return at + 2;
    at += buffer[at] + 1;
  }
  return at + 1;
}

/** The response code and IPv4 addresses of a DNS answer. */
export function parseAnswer(buffer) {
  const rcode = buffer[3] & 0x0f;
  const questions = buffer.readUInt16BE(4);
  const answers = buffer.readUInt16BE(6);
  let at = 12;
  for (let index = 0; index < questions; index += 1) at = skipName(buffer, at) + 4;
  const addresses = [];
  for (let index = 0; index < answers && at < buffer.length; index += 1) {
    at = skipName(buffer, at);
    const type = buffer.readUInt16BE(at);
    const length = buffer.readUInt16BE(at + 8);
    at += 10;
    if (type === 1 && length === 4) addresses.push([...buffer.subarray(at, at + 4)].join("."));
    at += length;
  }
  return { rcode, addresses };
}

async function ask(url, domain) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${url}?dns=${encodeQuery(domain)}`, {
        headers: { accept: "application/dns-message" },
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) return parseAnswer(Buffer.from(await response.arrayBuffer()));
    } catch {
      // Retried below.
    }
    await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
  }
  return null;
}

/** What the filters say about one site: how many answered and how many call it adult. */
async function opinionOf(domain) {
  const real = await ask(plain, domain);
  let answered = 0;
  let votes = 0;
  for (const filter of Object.values(filters)) {
    const answer = await ask(filter.url, domain);
    if (!answer || !real) continue;
    answered += 1;
    if (filter.blocks(answer, real)) votes += 1;
  }
  return { alive: real ? real.rcode !== 3 : null, answered, votes };
}

export async function askFilters(domains, { concurrency = 8 } = {}) {
  const opinions = new Map();
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < domains.length) {
        const domain = domains[next];
        next += 1;
        opinions.set(domain, await opinionOf(domain));
      }
    }),
  );
  return opinions;
}

/**
 * A newly blocked site is held back when all three filters answered and none
 * calls it adult. A newly unblocked one stays blocked when it still exists and
 * at least two call it adult. A filter that did not answer changes nothing.
 */
export function decide({ newlyBlocked, newlyUnblocked, opinions }) {
  const heldBack = newlyBlocked.filter((domain) => {
    const opinion = opinions.get(domain);
    return opinion?.answered === 3 && opinion.votes === 0;
  });
  const keptBlocked = newlyUnblocked.filter((domain) => {
    const opinion = opinions.get(domain);
    return opinion?.alive === true && opinion.votes >= 2;
  });
  return { heldBack, keptBlocked };
}
