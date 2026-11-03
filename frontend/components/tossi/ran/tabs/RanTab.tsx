"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Seg } from "@/components/tossi/ui";
import { useAuth } from "@/utils/auth";

// Agents, Servers and Deploy each have a RAN tab: the TOSSI RAN backend's own version of that page (its layer agents,
// its servers, its stacks). The tab is ?view=ran in the URL, so a link or a reload keeps it. The pages that read it sit
// in a Suspense boundary (useSearchParams).

/** Whether the page shows its RAN tab, and a setter that keeps the rest of the query. */
export function useRanTab(): [boolean, (on: boolean) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const ran = params.get("view") === "ran";
  const set = (on: boolean) => {
    const q = new URLSearchParams(params.toString());
    if (on) q.set("view", "ran");
    else q.delete("view");
    const s = q.toString();
    router.replace(s ? `${path}?${s}` : path, { scroll: false });
  };
  return [ran, set];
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
