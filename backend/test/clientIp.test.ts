import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { createClientIpResolver } from "../src/clientIp.js";

/** A request as the resolver sees it: the TCP peer plus headers. */
const req = (peer: string | undefined, headers: Record<string, string | string[]> = {}) =>
  ({ socket: { remoteAddress: peer }, headers }) as unknown as IncomingMessage;

const trusting = (ips: string[], header = "X-Forwarded-For") => createClientIpResolver({ enabled: true, ips, header });
const off = createClientIpResolver({ enabled: false, ips: [], header: "X-Forwarded-For" });

describe("client IP resolution", () => {
  describe("trust off", () => {
    it("is always the socket peer, whatever headers say", () => {
      expect(off(req("203.0.113.7", { "x-forwarded-for": "1.2.3.4" }))).toBe("203.0.113.7");
      expect(off(req(undefined))).toBe("unknown");
    });
    it("normalises IPv4-mapped IPv6 peers so one client is one key", () => {
      expect(off(req("::ffff:203.0.113.7"))).toBe("203.0.113.7");
      expect(off(req("2001:db8::1"))).toBe("2001:db8::1");
    });
  });

  describe("trust on", () => {
    const proxy = trusting(["172.20.0.0/16"]);

    it("takes the client from the header when the peer is a trusted proxy", () => {
      expect(proxy(req("172.20.0.5", { "x-forwarded-for": "198.51.100.4" }))).toBe("198.51.100.4");
    });

    it("ignores the header when the peer is NOT a trusted proxy (anyone can send it)", () => {
      expect(proxy(req("203.0.113.7", { "x-forwarded-for": "198.51.100.4" }))).toBe("203.0.113.7");
      expect(proxy(req("172.21.0.5", { "x-forwarded-for": "198.51.100.4" }))).toBe("172.21.0.5");
    });

    it("falls back to the peer when the proxy sent no header", () => {
      expect(proxy(req("172.20.0.5"))).toBe("172.20.0.5");
    });

    it("is not fooled by addresses the client put at the front of the list", () => {
      // client sent "X-Forwarded-For: 9.9.9.9"; the trusted proxy appended the address it actually saw
      expect(proxy(req("172.20.0.5", { "x-forwarded-for": "9.9.9.9, 198.51.100.4" }))).toBe("198.51.100.4");
    });

    it("skips every trusted hop, walking from the right", () => {
      const chain = trusting(["172.20.0.0/16", "10.0.0.0/8"]);
      expect(chain(req("172.20.0.5", { "x-forwarded-for": "198.51.100.4, 10.1.2.3" }))).toBe("198.51.100.4");
      expect(chain(req("172.20.0.5", { "x-forwarded-for": "198.51.100.4, 203.0.113.9, 10.1.2.3" }))).toBe("203.0.113.9");
    });

    it("treats a repeated header (joined by Node as an array) like one list", () => {
      expect(proxy(req("172.20.0.5", { "x-forwarded-for": ["9.9.9.9", "198.51.100.4"] }))).toBe("198.51.100.4");
    });

    it("works with IPv6 clients and IPv4-mapped proxy peers", () => {
      expect(proxy(req("::ffff:172.20.0.5", { "x-forwarded-for": "2001:db8::42" }))).toBe("2001:db8::42");
    });

    it("never returns something that is not an IP address", () => {
      expect(proxy(req("172.20.0.5", { "x-forwarded-for": "not-an-ip" }))).toBe("172.20.0.5");
      expect(proxy(req("172.20.0.5", { "x-forwarded-for": "198.51.100.4, <script>" }))).toBe("172.20.0.5");
    });

    it("accepts the loopback / uniquelocal keywords", () => {
      expect(trusting(["loopback"])(req("127.0.0.1", { "x-forwarded-for": "198.51.100.4" }))).toBe("198.51.100.4");
      expect(trusting(["uniquelocal"])(req("10.4.4.4", { "x-forwarded-for": "198.51.100.4" }))).toBe("198.51.100.4");
      expect(trusting(["loopback"])(req("10.4.4.4", { "x-forwarded-for": "198.51.100.4" }))).toBe("10.4.4.4");
    });
  });

  describe("a different header", () => {
    const cf = trusting(["172.20.0.0/16"], "CF-Connecting-IP");

    it("reads only the configured header", () => {
      expect(cf(req("172.20.0.5", { "cf-connecting-ip": "198.51.100.4" }))).toBe("198.51.100.4");
      expect(cf(req("172.20.0.5", { "x-forwarded-for": "198.51.100.4" }))).toBe("172.20.0.5");
    });

    it("is case-insensitive about the header name", () => {
      expect(trusting(["172.20.0.0/16"], "X-REAL-IP")(req("172.20.0.5", { "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    });

    it("still ignores it from an untrusted peer", () => {
      expect(cf(req("203.0.113.7", { "cf-connecting-ip": "198.51.100.4" }))).toBe("203.0.113.7");
    });
  });
});
