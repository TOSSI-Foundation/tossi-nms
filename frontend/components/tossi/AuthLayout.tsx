"use client";

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { RAN_SAMPLE, SAMPLE } from "@/utils/sample";
import { Icon } from "./Icon";
import { ThemeToggle } from "./TopBar";
import TossiLogo from "./Logo";

/** Caps Lock on or off, read from the keys pressed in the form the handlers are spread on (the browser cannot tell
 *  before a key is pressed). A password typed in capitals is the commonest reason a sign-in fails. */
export function useCapsLock(): [boolean, { onKeyDown: (e: KeyboardEvent) => void; onKeyUp: (e: KeyboardEvent) => void }] {
  const [on, setOn] = useState(false);
  const read = (e: KeyboardEvent) => {
    if (typeof e.getModifierState === "function") setOn(e.getModifierState("CapsLock"));
  };
  return [on, { onKeyDown: read, onKeyUp: read }];
}

export function CapsLockNote({ on }: { on: boolean }) {
  return on ? (
    <p className="t-capslock" role="status">
      Caps Lock is on.
    </p>
  ) : null;
}

export default function AuthLayout({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className="t-auth">
      <div className="t-auth__theme">
        <ThemeToggle />
      </div>
      <div className="t-auth__brand">
        <TossiLogo className="t-auth__logo" big />
        <div className="t-auth__name">TOSSI NMS</div>
        <div className="t-auth__tag">Network Management System</div>
      </div>
      <div className="t-auth__card">
        <div className="t-auth__head">
          <h1 className="t-auth__title">{title}</h1>
          {sub && <div className="t-auth__sub">{sub}</div>}
        </div>
        <div className="t-auth__body">{children}</div>
        {SAMPLE && (
          <p className="t-auth__sample">
            <Icon.info size={16} />
            {RAN_SAMPLE ? (
              <span>
                <b>Sample data.</b> This NMS is not connected to a live network: any username and password opens an admin session, and nothing done here reaches a real network.
              </span>
            ) : (
              // a sample build pointed at a real RAN backend (TOSSI_RAN_URL): its RAN pages act on that RAN
              <span>
                <b>Sample data, except TOSSI RAN.</b> Any username and password opens an admin session. The core, the agents and Deploy are a sample, but
                TOSSI RAN is a live RAN backend: its controls (cells, gNBs, the UE simulator) act on it.
              </span>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
