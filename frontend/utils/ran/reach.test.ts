// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { notConnected } from "./reach";
import type { DeployTarget } from "@/utils/deploy";

const t = (name: string, connected: boolean, host = false) => ({ name, connected, host, address: "", user: "", reachable: null, deployed: false }) as DeployTarget;

describe("notConnected", () => {
  const deploy = [t("host", true, true), t("10-0-0-7", true), t("10-0-0-8", false)];
  it("never holds back this server", () => expect(notConnected("host", deploy)).toBe(""));
  it("lets a connected server be picked", () => expect(notConnected("10-0-0-7", deploy)).toBe(""));
  it("holds back a server that is not connected", () => expect(notConnected("10-0-0-8", deploy)).toBe("Not connected on the Servers page"));
  it("holds back a server no longer on the Servers page", () => expect(notConnected("10-0-0-9", deploy)).toBe("Not on the Servers page"));
  it("holds nothing back before the deploy agent answers", () => expect(notConnected("10-0-0-8", undefined)).toBe(""));
});
