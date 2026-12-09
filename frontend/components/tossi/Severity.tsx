// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import Link from "next/link";
import { useAgents } from "@/utils/agents/hooks";
import { SEVERITIES, SEVERITY_LABEL, SEVERITY_MEANS, useAlarms, type AlarmSeverity } from "@/utils/alarms";
import { Icon } from "./Icon";
import { known, asWords } from "@/utils/lookup";

// An X.733 severity reads by its word and its own colour, never by colour alone: critical solid red, major red,
// minor amber, warning blue. The top bar's alarm summary, the sidebar and the Alarms page use the same.
export function SevBadge({ s, n, title }: { s: AlarmSeverity; n?: number; title?: string }) {
  return (
    <span className={`t-sev is-${s}`} title={title ?? `${known(SEVERITY_LABEL, s, asWords)}: ${known(SEVERITY_MEANS, s, () => "").toLowerCase()}`}>
      {n !== undefined && <b>{n}</b>}
      {known(SEVERITY_LABEL, s, asWords)}
    </span>
  );
}

/** The top bar's alarm summary, as on a NOC's alarm bar: every source's active alarms by severity; it opens the
 *  Alarms page. Until a source has answered it claims nothing, so "No active alarms" always means it was asked. */
export function AlarmBar() {
  const { count, sources } = useAlarms();
  const heard = sources.some((s) => s.state === "ok" || s.state === "lost");
  const reading = sources.some((s) => s.state === "reading");
  const { error } = useAgents();
  // a source that never answered is not covered: the bar names it, and is quiet only when every source answered.
  // TOSSI Agents answering 503 have no link from this NMS: "not connected", as AgentsOffline, Overview and Alarms say
  const unheard = sources
    .filter((s) => s.state === "none")
    .map((s) =>
      s.token
        ? "TOSSI RAN needs its access token"
        : s.name === "TOSSI Agents" && error instanceof Error && /: 503$/.test(error.message)
          ? "TOSSI Agents not connected"
          : `${s.name} not answering`,
    );
  const quiet = heard && !reading && unheard.length === 0;
  const shown = SEVERITIES.filter((s) => count[s] > 0);
  const missing = unheard.length ? `; ${unheard.join(" and ")}` : "";
  const text = shown.length
    ? `${shown.map((s) => `${count[s]} ${known(SEVERITY_LABEL, s, asWords).toLowerCase()}`).join(", ")}${missing}`
    : quiet
      ? "no active alarms"
      : reading
        ? "reading the alarm sources"
        : heard
          ? `no active alarms from the sources that answer${missing}`
          : "no alarm source answers";
  return (
    <Link href="/alarms" className="t-topbtn t-almbar" aria-label={`Alarms: ${text}`} title={`Active alarms, every source and every site: ${text}`}>
      {shown.length ? <Icon.alert size={16} /> : quiet ? <Icon.check size={16} /> : <Icon.alert size={16} />}
      {shown.length ? (
        <>
          {shown.map((s) => (
            <SevBadge key={s} s={s} n={count[s]} />
          ))}
          {unheard.length > 0 && <span>{unheard.join(", ")}</span>}
        </>
      ) : (
        <span>{quiet ? "No active alarms" : heard && !reading ? unheard.join(", ") : "Alarms"}</span>
      )}
    </Link>
  );
}
