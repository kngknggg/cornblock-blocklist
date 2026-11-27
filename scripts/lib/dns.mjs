import { Buffer } from "node:buffer";
import http2 from "node:http2";

// Whether a site still exists, asked over encrypted DNS. "dead" means the name
// does not exist at all (NXDOMAIN); a site with no address today, or a resolver
// that could not say, counts as alive, because dropping a real site is worse
// than keeping a dead one.

const resolvers = {
  cloudflare: { origin: "https://cloudflare-dns.com", path: "/dns-query" },
  google: { origin: "https://dns.google", path: "/dns-query" },
};

function encodeQuery(domain) {
  const bytes = [0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
  for (const label of domain.split(".")) bytes.push(label.length, ...Buffer.from(label, "latin1"));
  bytes.push(0, 0, 1, 0, 1);
  return Buffer.from(bytes).toString("base64url");
}

class Connection {
  constructor(resolver) {
    this.resolver = resolvers[resolver];
    this.session = null;
  }

  open() {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    this.session = http2.connect(this.resolver.origin);
    this.session.on("error", () => {});
    this.session.on("goaway", () => this.session?.close());
    return this.session;
  }

  ask(domain) {
    return new Promise((resolve, reject) => {
      const request = this.open().request({
        ":path": `${this.resolver.path}?dns=${encodeQuery(domain)}`,
        accept: "application/dns-message",
      });
      const chunks = [];
      let status = 0;
      request.setTimeout(10_000, () => request.close(http2.constants.NGHTTP2_CANCEL));
      request.on("response", (headers) => (status = headers[":status"]));
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("error", reject);
      request.on("close", () => {
        const body = Buffer.concat(chunks);
        if (status !== 200 || body.length < 12) reject(new Error(`HTTP ${status}`));
        else resolve(body[3] & 0x0f);
      });
      request.end();
    });
  }

  close() {
    this.session?.close();
  }
}

/** `onResult(domain, "dead" | "alive" | "unknown")` once per domain, in no order. */
export async function checkDomains(domains, { resolver, connections = 6, perConnection = 60, onResult }) {
  let next = 0;
  async function worker(connection) {
    while (next < domains.length) {
      const domain = domains[next];
      next += 1;
      let result = "unknown";
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          const code = await connection.ask(domain);
          if (code === 3) result = "dead";
          else if (code === 0) result = "alive";
          if (code === 3 || code === 0) break;
          if (code !== 2) break;
        } catch {
          // Retried below; a resolver that never answers leaves it "unknown".
        }
        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt + Math.random() * 300));
      }
      onResult(domain, result);
    }
  }

  const pool = Array.from({ length: connections }, () => new Connection(resolver));
  await Promise.all(pool.flatMap((connection) => Array.from({ length: perConnection }, () => worker(connection))));
  for (const connection of pool) connection.close();
}
