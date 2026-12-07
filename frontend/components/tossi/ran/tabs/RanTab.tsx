// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Seg } from "@/components/tossi/ui";
import { useAuth } from "@/utils/auth";

// Agents, Servers and Deploy each have a RAN tab: the TOSSI RAN backend's own version of that page (its layer agents,
// its servers, its stacks). The tab is ?view=ran in the URL, so a link or a reload keeps it. The pages that read it sit
// in a Suspense boundary (useSearchParams).

/** The page's view (?view=, "main" when unset), and a setter that keeps the rest of the query. */
export function useView(): [string, (v: string) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const set = (v: string) => {
    const q = new URLSearchParams(params.toString());
    if (v !== "main") q.set("view", v);
    else q.delete("view");
    const s = q.toString();
    router.replace(s ? `${path}?${s}` : path, { scroll: false });
  };
  return [params.get("view") || "main", set];
}

/** Whether the page shows its RAN tab, and a setter that keeps the rest of the query. */
export function useRanTab(): [boolean, (on: boolean) => void] {
  const [view, set] = useView();
  return [view === "ran", (on) => set(on ? "ran" : "main")];
}

/** A switch of more than two views (Deploy: TOSSI Core, TOSSI RAN, ISAC). */
export function ViewSwitch({ value, onChange, options, primary }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; primary?: boolean }) {
  return (
    <div className={`t-ran-tabswitch${primary ? " t-ran-tabswitch--primary" : ""}`}>
      <Seg options={options} value={options.some((o) => o.value === value) ? value : "main"} onChange={onChange} />
    </div>
  );
}

/** The switch under the page head: the page's own view, or its RAN tab. */
export function RanTabSwitch({ ran, onChange, main, label }: { ran: boolean; onChange: (on: boolean) => void; main: string; label: string }) {
  return (
    <div className="t-ran-tabswitch">
      <Seg
        options={[
          { value: "main", label: main },
          { value: "ran", label },
        ]}
        value={ran ? "ran" : "main"}
        onChange={(v) => onChange(v === "ran")}
      />
    </div>
  );
}

/** Changes to the RAN (agents, servers, stacks, processes, a cell's lock and bar, the simulated UEs, the alarm history)
 *  are for admins, as everywhere else in this NMS. */
export function useRanAdmin(): { admin: boolean; why: string } {
  const { user } = useAuth();
  const admin = user?.role === 1;
  return { admin, why: admin ? "" : "Only admins can change the RAN." };
}


/** A request's error, said where the request was made. */
export function ErrLine({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div role="alert" className="t-ran-err">
      {text}
    </div>
  );
}

/** RAN overview's tabs. Each is its own page, so links such as /ran/cells?pci=1 keep working. */
const RAN_NET_TABS = [
  { value: "/ran/overview", label: "Overview" },
  { value: "/ran/kpis", label: "KPIs" },
  { value: "/ran/cells", label: "Cells" },
  { value: "/ran/ues", label: "UEs" },
];
export function RanNetTabs() {
  const path = usePathname();
  const router = useRouter();
  return (
    <div className="t-ran-tabswitch">
      <Seg label="RAN overview" options={RAN_NET_TABS} value={path} onChange={(v) => router.push(v)} />
    </div>
  );
}
