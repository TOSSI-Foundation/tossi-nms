// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useRef, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { Modal } from "@/components/tossi/vanilla";

// A Vanilla modal drawn on <body>, in the TOSSI skin. Inside the page it would live in the content's own layer (.t-main
// is isolated), where the sidebar and the top bar cover it whatever its z-index. When it closes, focus goes back to
// what opened it (Vanilla's modal leaves it on <body>).
export function BodyModal(props: ComponentProps<typeof Modal>) {
  const opener = useRef(typeof document === "undefined" ? null : document.activeElement);
  useEffect(
    () => () => {
      const el = opener.current;
      if (el instanceof HTMLElement && el.isConnected) el.focus();
    },
    [],
  );
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="t-skin">
      <Modal {...props} />
    </div>,
    document.body,
  );
}
