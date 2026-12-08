// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { lanOf, netsOf } from "./lan";

test("a server is on the host network that holds its address, else its /24", () => {
  const nets = netsOf(["10.10.1.111/16", "192.168.252.0/24", "bad", "10.0.0.1/32"]);
  expect(nets.map((n) => n.name)).toEqual(["192.168.252.0/24", "10.10.0.0/16"]);
  // a /16: two /24s are one LAN
  expect(lanOf("10.10.1.113", nets)).toBe("10.10.0.0/16");
  expect(lanOf("10.10.2.21", nets)).toBe("10.10.0.0/16");
  expect(lanOf("192.168.252.7", nets)).toBe("192.168.252.0/24");
  // on none of the host's networks, or no scan yet: its /24
  expect(lanOf("172.16.5.9", nets)).toBe("172.16.5.0/24");
  expect(lanOf("10.10.1.113", [])).toBe("10.10.1.0/24");
  // the narrowest network wins
  expect(lanOf("10.10.1.5", netsOf(["10.0.0.0/8", "10.10.1.0/24"]))).toBe("10.10.1.0/24");
  expect(lanOf("server-a", nets)).toBeNull();
  expect(lanOf("10.10.1.300", nets)).toBeNull();
});
