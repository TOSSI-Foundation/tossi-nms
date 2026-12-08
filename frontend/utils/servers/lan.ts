// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Which LAN a server is on (Servers page): the network of the TOSSI Agents host that holds its address, from the last
// LAN scan ("10.10.0.0/16", or "10.10.1.111/24" as the host's own address and prefix). An address on none of them, or
// no scan yet, is taken as on its /24.

const ip4 = (a: string): number | null => {
  const m = a.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m || m.slice(1).some((x) => +x > 255)) return null;
  return ((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + +m[4];
};
const str = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
const maskOf = (p: number) => (p === 0 ? 0 : (~0 << (32 - p)) >>> 0);

type Net = { base: number; mask: number; name: string; prefix: number };

/** the host's networks, the narrowest first so an address lands on the most specific one */
export function netsOf(cidrs: string[]): Net[] {
  const out: Net[] = [];
  for (const c of cidrs) {
    const [a, p] = c.split("/");
    const ip = ip4(a ?? "");
    const prefix = Number(p);
    // a /31 or /32 is a single link, not a LAN; under /8 is not a LAN either
    if (ip === null || !Number.isInteger(prefix) || prefix < 8 || prefix > 30) continue;
    const mask = maskOf(prefix);
    const base = (ip & mask) >>> 0;
    if (!out.some((n) => n.base === base && n.prefix === prefix)) out.push({ base, mask, prefix, name: `${str(base)}/${prefix}` });
  }
  return out.sort((x, y) => y.prefix - x.prefix);
}

/** the LAN of an address: the host network holding it, else its /24; null when it is not an IPv4 address */
export function lanOf(address: string | undefined, nets: Net[]): string | null {
  const ip = ip4(address ?? "");
  if (ip === null) return null;
  const n = nets.find((x) => ((ip & x.mask) >>> 0) === x.base);
  return n ? n.name : `${str((ip & maskOf(24)) >>> 0)}/24`;
}
