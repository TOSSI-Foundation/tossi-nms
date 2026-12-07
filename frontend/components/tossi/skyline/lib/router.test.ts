// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

jest.mock("next/navigation", () => ({}));
import { nmsPath } from "./router";

test("skyline's routes go to the NMS pages, with the caller's query kept", () => {
  expect(nmsPath("/builder")).toBe("/ran/scenario-builder");
  expect(nmsPath("/builder?scene=a%20b")).toBe("/ran/scenario-builder?scene=a+b");
  expect(nmsPath("/sensing/sionna?scene=x")).toBe("/ran/isac?view=rt&scene=x");
  expect(nmsPath("/sensing/live")).toBe("/ran/isac?view=sim");
  expect(nmsPath("/scenes")).toBe("/ran/scenes");
  expect(nmsPath("/builderx")).toBe("/builderx");
  expect(nmsPath("/ran/uesim")).toBe("/ran/uesim");
});
