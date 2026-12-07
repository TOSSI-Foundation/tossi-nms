// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Which TOSSI Core the configuration pages (subscribers, slices, device groups, gNodeBs, UPFs) work on: the server it
// is deployed on (the deploy agent's targets). Every TOSSI Core has its own NMS, its configuration server; this NMS
// passes the calls on to it (header X-Tossi-Core). Empty: this NMS's own data.
const KEY = "tossi-core-server";
export const CORE_HEADER = "X-Tossi-Core";

export function coreServer(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function setCoreServer(name: string): void {
  try {
    if (name) localStorage.setItem(KEY, name);
    else localStorage.removeItem(KEY);
  } catch {
    // no storage (private window): the calls stay on this NMS
  }
}

// One NMS: every core's subscribers, slices and gNodeBs are kept in this NMS (a core has no NMS of its own), so the
// calls are never passed on. (Before, each core had its own NMS and the header named it.)
export const coreHeaders = (): Record<string, string> => ({});
