// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { asWords, known } from "./lookup";

describe("known", () => {
  const T: Record<string, string> = { deploy: "Deploy" };
  it("gives the table's value for a key it has", () => expect(known(T, "deploy", asWords)).toBe("Deploy"));
  it("gives the fallback for a key it lacks, never undefined", () => expect(known(T, "unms-deploy", asWords)).toBe("Unms deploy"));
  it("does not take keys from the object prototype", () => expect(known(T, "toString", asWords)).toBe("ToString"));
  it("copes with no key at all", () => {
    expect(known(T, undefined, asWords)).toBe("Unknown");
    expect(known(T, null, () => "x")).toBe("x");
  });
});
