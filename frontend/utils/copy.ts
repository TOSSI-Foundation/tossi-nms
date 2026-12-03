// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// Copies text to the clipboard. navigator.clipboard exists only on https or localhost, and the NMS is usually opened
// over plain http on the server's address, so a hidden textarea and the browser's copy command are used instead.
export function copyText(text: string): boolean {
  try {
    const t = document.createElement("textarea");
    t.value = text;
    t.style.position = "fixed";
    t.style.opacity = "0";
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(t);
    return ok;
  } catch {
    return false;
  }
}
