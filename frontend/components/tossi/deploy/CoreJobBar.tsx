"use client";
// A TossiCore deploy, Kubernetes install or destroy running now, in the top bar on every page, as a RAN deploy is
// (operator 2026-12-05: "like this on top, show this in core deploy also"). From the deploy agent's light status: no
// step is checked to answer it, so polling it every few seconds costs nothing.
import Link from "next/link";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getDeployProgress } from "@/utils/deploy";
import { parseRun } from "@/utils/deployLog";

const mmss = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, "0")}`;
const WHAT = { deploy: "deploy", destroy: "remove", kubernetes: "Kubernetes on" } as const;

export function CoreJobBar() {
  const [, tick] = useState(0);
  const host = useQuery({ queryKey: ["deploy", "activity", "host"], queryFn: () => getDeployProgress("host"), refetchInterval: 3000, retry: false });
  const on = host.data?.busy_on ?? null;
  // a deploy on another server: its own lines and end come from that server's status
  const other = useQuery({
    queryKey: ["deploy", "activity", on],
    queryFn: () => getDeployProgress(on as string),
    enabled: !!on && on !== host.data?.target,
    refetchInterval: 3000,
    retry: false,
  });
  const st = on && on !== host.data?.target ? other.data : host.data;
  const now = Date.now() / 1000;
  const ended = st?.last?.ended_at ?? 0;
  const justDone = !st?.running && ended > 0 && now - ended < 30;
  useEffect(() => {
    if (!st?.running && !justDone) return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [st?.running, justDone]);
  if (!st || (!st.running && !justDone)) return null;
  const action = (st.running ? st.action : st.last?.action) ?? "deploy";
  const where = (st.target ?? on) === "host" ? "this server" : (st.target ?? on ?? "");
  const run = parseRun(st.lines ?? []);
  const step = [...run.steps].reverse().find((x) => !x.result)?.title ?? (run.steps.length ? run.steps[run.steps.length - 1].title : "starting");
  const tone = st.running ? "" : st.last?.ok ? " is-ok" : " is-bad";
  return (
    <>
      <Link href="/core/deploy" className={`t-ranjob${tone}`} title={(st.lines ?? []).slice(-6).join("\n")}>
        <b>{WHAT[action as keyof typeof WHAT] ?? action}</b> <span className="t-mono">TossiCore</span>
        <span className="t-ranjob__step">
          {" "}· {where} · {st.running ? `${step} · ${st.started_at ? mmss(now - st.started_at) : ""}` : st.last?.ok ? "done" : "stopped"}
        </span>
      </Link>
      <span className={`t-ranjob__bar${tone}`} aria-hidden />
    </>
  );
}
