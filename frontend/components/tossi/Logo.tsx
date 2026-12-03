// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The logo exactly as the PNG: 36px in the sidebar, 96px on the login and set-up pages.
export default function TossiLogo({ className, big = false }: { className: string; big?: boolean }) {
  const size = big ? 96 : 36;
  return (
    <span className="t-logo">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={className} src="/tossi-logo.png" alt="TOSSI" width={size} height={size} />
    </span>
  );
}
