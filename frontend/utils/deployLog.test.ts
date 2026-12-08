// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { parseRun } from "@/utils/deployLog";

test("a core add-on still starting is \"not up yet\", never FAILED, and the run is not stopped by it", () => {
  const r = parseRun([
    "14:31:41   our IMS (Kamailio + SETU) …",
    "14:41:48   our IMS (Kamailio + SETU): not up yet (ims-mysql: still downloading). TossiCore runs without it; deploy again to finish it",
    "14:41:49 done",
  ]);
  expect(r.steps[0].result).toBe("later");
  expect(r.end).toBe("done");
});

test("a real failure is still FAILED", () => {
  const r = parseRun(["10:00:00   TossiCore network functions …", "10:05:00   TossiCore network functions: failed: amf cannot start"]);
  expect(r.steps[0].result).toBe("bad");
});
