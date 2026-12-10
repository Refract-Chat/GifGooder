import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import type { RequestHandler } from "express";
import proxyaddr from "proxy-addr";

export interface TrustProxyConfig {
  /** Master switch. Off: proxy headers are never read, whoever sends them. */
  enabled: boolean;
  /** Addresses/CIDRs of the proxies we trust (e.g. "172.20.0.0/16", "loopback"). */
  ips: string[];
  /** Header the trusted proxy puts the client address in, e.g. X-Forwarded-For or CF-Connecting-IP. */
  header: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The real client address: the socket peer, or what a trusted proxy says it forwarded. */
      clientIp: string;
    }
  }
}

/** One key per client: drop the IPv4-in-IPv6 prefix so "::ffff:1.2.3.4" and "1.2.3.4" are the same client. */
const normalize = (ip: string | undefined): string => (ip ?? "unknown").replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");

/** Throws on an address or CIDR that can't be parsed, so a typo fails at startup rather than silently trusting nothing. */
export function validateTrustedIps(ips: string[]): void {
  proxyaddr.compile(ips);
}

/**
 * Work out who the client is.
 *
 * The header is only believed when the TCP peer is one of the trusted proxies, and the list is read
 * from the right, skipping trusted proxies, so entries a client prepended itself are never reached.
 * Anything that doesn't resolve to a real IP address falls back to the socket peer.
 */
export function createClientIpResolver(cfg: TrustProxyConfig): (req: IncomingMessage) => string {
  const peer = (req: IncomingMessage) => normalize(req.socket.remoteAddress);
  if (!cfg.enabled) return peer;

  const trust = proxyaddr.compile(cfg.ips);
  const header = cfg.header.toLowerCase();

  return (req) => {
    const raw = req.headers[header];
    const value = Array.isArray(raw) ? raw.join(",") : raw;
    // proxy-addr reads X-Forwarded-For from a request; present our configured header as that.
    const view = { connection: req.socket, socket: req.socket, headers: { "x-forwarded-for": value } } as unknown as IncomingMessage;
    const resolved = normalize(proxyaddr(view, trust));
    return isIP(resolved) ? resolved : peer(req);
  };
}

/** Sets `req.clientIp` for everything after it. Mount first. */
export function clientIpMiddleware(resolve: (req: IncomingMessage) => string): RequestHandler {
  return (req, _res, next) => {
    req.clientIp = resolve(req);
    next();
  };
}
