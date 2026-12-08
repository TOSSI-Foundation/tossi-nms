/** @jest-environment jsdom */
// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { act } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider } from "@/utils/auth";

let path = "/";
let cookies: Record<string, string> = {};
const replace = jest.fn();
jest.mock("next/navigation", () => ({ usePathname: () => path, useRouter: () => ({ replace }) }));
const setCookie = jest.fn();
const removeCookie = jest.fn();   // the same functions every render, as react-cookie gives
jest.mock("react-cookie", () => ({ useCookies: () => [cookies, setCookie, removeCookie] }));
jest.mock("jwt-decode", () => ({ jwtDecode: () => ({ username: "admin", exp: Date.now() / 1000 + 3600 }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function page(): Promise<string> {
  const el = document.createElement("div");
  await act(async () => {
    createRoot(el).render(<AuthProvider><p>the overview</p></AuthProvider>);
  });
  return el.textContent || "";
}

beforeEach(() => {
  replace.mockClear();
  cookies = {};
});

test("a page that needs a session never shows without one: it goes to the login page", async () => {
  path = "/";
  expect(await page()).not.toContain("the overview");
  expect(replace).toHaveBeenCalledWith("/login");
});

test("the login page shows without a session", async () => {
  path = "/login";
  expect(await page()).toContain("the overview");
  expect(replace).not.toHaveBeenCalled();
});

test("with a session the page shows", async () => {
  path = "/";
  cookies = { user_token: "a.b.c" };
  expect(await page()).toContain("the overview");
  expect(replace).not.toHaveBeenCalled();
});
