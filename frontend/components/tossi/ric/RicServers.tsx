// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Step } from "@/components/tossi/smo/common";
import { ServerCard } from "@/components/tossi/smo/ServerCard";
import { Icon } from "@/components/tossi/Icon";
import { RAN_RULE, orderServers, ricApi, serverBadge, sharedNotice, useRicAdmin, useRicRefresh, useServers, useTargets, isRanServer, type ServerLook, type Servers } from "@/utils/ric/api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** TOSSI NRT RIC, Deploy, step 1: the servers the RIC can go on, each looked at before it is chosen (read-only). A RAN server is shown
 *  and cannot be chosen: the RIC and the SMO never share a server with the RAN. */
export function RicServers({ disabled }: { disabled?: boolean }) {
  const servers = useServers();
  const t = useTargets();
  const qc = useQueryClient();
  const refresh = useRicRefresh();
  const { admin, why } = useRicAdmin();
  const [err, setErr] = useState("");
  const [looking, setLooking] = useState(false);
  const selected = t.data?.selected;
  const list = orderServers(servers.data?.servers ?? []);
  const chosen = list.find((s) => s.name === selected);
  const notice = sharedNotice(chosen);

  const choose = async (name: string) => {
    setErr("");
    try {
      await ricApi("/targets", { name });
      refresh();
    } catch (e) {
      setErr(msg(e));
    }
  };
  const lookAgain = async () => {
    setErr("");
    setLooking(true);
    try {
      qc.setQueryData(["ric", "servers"], await ricApi<Servers>("/servers?fresh=1"));
    } catch (e) {
      setErr(msg(e));
    } finally {
      setLooking(false);
    }
  };

  return (
    <Step
      n={1}
      id="ric-s1"
      title="Where to install it"
      note="The RIC is 14 pods. It may share a server with the SMO, and with the RAN (a warning). A cluster that already runs other things is allowed, and checked."
      actions={
        <button type="button" className="t-btn t-btn--sm" disabled={looking || servers.isFetching} onClick={lookAgain}>
          <Icon.check size={15} /> {looking || servers.isFetching ? "Looking…" : "Look again"}
        </button>
      }
    >
      <div className="t-core-sec__body t-smo-stepbody">
        {servers.isPending ? (
          <p className="t-smo-quiet">Looking at the servers (read-only; each one is asked over SSH).</p>
        ) : servers.error && !servers.data ? (
          <div className="t-banner t-banner--down">{servers.error.message}</div>
        ) : (
          <div className="t-smo-servers" role="radiogroup" aria-label="The server the RIC goes on">
            {list.map((s) => {
              const never = false; // a RAN server is allowed, with a warning (operator 2026-11-29)
              return (
                <ServerCard
                  key={s.name}
                  s={s}
                  badge={serverBadge(s)}
                  on={s.name === selected}
                  never={never}
                  rule={RAN_RULE}
                  disabled={!admin || !!disabled || never}
                  why={never ? RAN_RULE : disabled ? "A job is running: the server cannot be changed now" : admin ? undefined : why}
                  onChoose={() => choose(s.name)}
                />
              );
            })}
          </div>
        )}
        {err && <div className="t-banner t-banner--down">{err}</div>}
        {isRanServer(chosen) && (
          <div className="t-smo-note is-warn">
            <b>This server runs the RAN.</b> The RIC can go here too: it shares the server&rsquo;s CPU and memory with the RAN.
          </div>
        )}
        {notice && (
          <div className="t-smo-note is-warn">
            <b>{notice.title}</b>
            <ul>
              {notice.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}
        {!servers.isPending && list.length === 1 && <p className="t-smo-quiet">Only one server is listed. Another server shows up here once it is added on the Servers page.</p>}
      </div>
    </Step>
  );
}
