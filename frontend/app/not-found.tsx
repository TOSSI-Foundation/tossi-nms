// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import Link from "next/link";
import type { Metadata } from "next";
import "./globals.scss";
import AuthLayout from "@/components/tossi/AuthLayout";

export const metadata: Metadata = { title: "Page not found · TOSSI NMS" };

// An address the NMS has no page for, in the TOSSI skin (Next's own 404 page is unstyled, black on white).
export default function NotFound() {
  return (
    <div className="t-skin">
      <AuthLayout title="Page not found" sub="The NMS has no page at this address. Check it for a typo, or start again from the Overview.">
        <Link href="/overview" className="t-btn t-btn--primary">
          Go to Overview
        </Link>
      </AuthLayout>
    </div>
  );
}
