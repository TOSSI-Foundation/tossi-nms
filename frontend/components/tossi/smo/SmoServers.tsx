"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { Icon } from "@/components/tossi/Icon";
import { RAN_RULE, smoApi, orderServers, serverBadge, serverLabel, sharedNotice, useServers, useSmoAdmin, useSmoRefresh, useTargets, type ServerLook, type Servers } from "@/utils/smo/api";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Facts({ s }: { s: ServerLook }) {
  const f = s.facts;
  const c = f?.cluster;
  const bits = [
    f?.kubernetes && f.kubernetes !== "no cluster reached" ? `Kubernetes ${f.kubernetes}` : "",
    c?.exists ? `${c.ready}/${c.nodes} node${c.nodes === 1 ? "" : "s"} ready` : "",
    c?.exists ? `${c.free_cpu} of ${c.cpu} CPUs and ${c.free_mem_gb} of ${c.mem_gb} GB free` : f?.cpu && f?.memory ? `${f.cpu} CPUs, ${f.memory}` : "",
  ].filter(Boolean);
  return bits.length ? <span className="t-faint">{bits.join(" · ")}</span> : null;
}

/** TOSSI SMO, Deploy, step 1: the servers the SMO can go on, each looked at before it is chosen (read-only). */
export function SmoServers({ disabled }: { disabled?: boolean }) {
  const servers = useServers();
  const t = useTargets();
  const qc = useQueryClient();
  const refresh = useSmoRefresh();
  const { admin, why } = useSmoAdmin();
  const [err, setErr] = useState("");
  const [looking, setLooking] = useState(false);
  const selected = t.data?.selected;
  const list = orderServers(servers.data?.servers ?? []);
  const chosen = list.find((s) => s.name === selected);
  const notice = sharedNotice(chosen);

  const choose = async (name: string) => {
    setErr("");
    try {
      await smoApi("/targets", { name });
      refresh();
    } catch (e) {
      setErr(msg(e));
    }
  };
  const lookAgain = async () => {
    setErr("");
    setLooking(true);
    try {
      qc.setQueryData(["smo", "servers"], await smoApi<Servers>("/servers?fresh=1"));
    } catch (e) {
      setErr(msg(e));
    } finally {
      setLooking(false);
    }
  };

  return (
    <Card>
      <CardHead
        title="1 · Where to install it"
        meta="A server of its own is best: the SMO is about 70 pods. A cluster that already runs other things is allowed, and checked."
        actions={
          <button type="button" className="t-btn t-btn--sm" disabled={looking || servers.isFetching} onClick={lookAgain}>
            <Icon.check size={15} /> {looking || servers.isFetching ? "Looking…" : "Look again"}
          </button>
        }
      />
      <div className="t-card__body t-stack" style={{ gap: 12 }}>
        {servers.isPending ? (
          <span className="t-faint">Looking at the servers (read-only; each one is asked over SSH)…</span>
        ) : servers.error && !servers.data ? (
          <div className="t-banner t-banner--down">{servers.error.message}</div>
        ) : (
          <div className="t-smo-servers" role="radiogroup" aria-label="The server the SMO goes on">
            {list.map((s) => {
              const b = serverBadge(s);
              const on = s.name === selected;
              const never = s.kind === "has-ran";
              const blocked = !admin || !!disabled || never;
              return (
                <button
                  key={s.name}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`t-smo-server${on ? " is-selected" : ""}${s.fits || s.kind === "ours" ? "" : " is-bad"}`}
                  disabled={blocked}
                  title={never ? RAN_RULE : disabled ? "A job is running: the server cannot be changed now" : admin ? undefined : why}
                  onClick={() => !on && choose(s.name)}
                >
                  <span className="t-smo-server__head">
                    <span className="t-mono t-smo-server__name">{serverLabel(s.name)}</span>
                    {s.address && <span className="t-faint t-mono">{s.address}</span>}
                    {on && <Pill tone="info">Selected</Pill>}
                  </span>
                  <span>
                    <Pill tone={b.tone}>{b.text}</Pill>
                  </span>
                  <span className="t-smo-server__text">{s.summary}</span>
                  {never && <b className="t-smo-server__text">{RAN_RULE}</b>}
                  <Facts s={s} />
                  {s.blocks.length > 0 && (
                    <ul className="t-smo-server__blocks">
                      {s.blocks.slice(0, 4).map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                      {s.blocks.length > 4 && <li>{`… and ${s.blocks.length - 4} more (run the check)`}</li>}
                    </ul>
                  )}
                  {s.fix && <span className="t-faint">{s.fix}</span>}
                </button>
              );
            })}
          </div>
        )}
        {err && <div className="t-banner t-banner--down">{err}</div>}
        {notice && (
          <div className="t-banner t-banner--warn t-smo-notice">
            <b>{notice.title}</b>
            <ul>
              {notice.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}
        {!servers.isPending && list.length === 1 && (
          <span className="t-faint">Only this server is listed. Another server shows up here once it is added on the Servers page.</span>
        )}
      </div>
    </Card>
  );
}
