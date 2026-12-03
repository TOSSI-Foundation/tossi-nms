// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, Empty, stampZ } from "@/components/tossi/ui";

// A page that fails while it draws shows this in its place, with the sidebar and top bar still there (without it the
// whole window goes blank).
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  // when it broke, for a bug report and for matching with the servers' logs
  const [at] = useState(() => Date.now());
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Card>
      <Empty
        icon="alert"
        title="This page stopped working"
        action={
          <>
            <button type="button" className="t-btn t-btn--primary" onClick={reset}>
              Try again
            </button>
            <Link href="/overview" className="t-btn">
              Go to Overview
            </Link>
          </>
        }
      >
        {error.message ? `It hit an error: ${error.message.replace(/\.$/, "")}.` : "It hit an error."} Try again, or open another page from the menu.
        <span className="t-faint" style={{ display: "block", marginTop: 8, fontSize: 14.5 }}>
          {`At ${stampZ(at)}${error.digest ? `, reference ${error.digest}` : ""}. If it keeps happening, `}
          <a href="https://github.com/TOSSI-Foundation/TOSSI-DEPLOY/issues" target="_blank" rel="noreferrer">
            report it
          </a>{" "}
          with this time.
        </span>
      </Empty>
    </Card>
  );
}
