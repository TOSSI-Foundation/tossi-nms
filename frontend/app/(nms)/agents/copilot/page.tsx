"use client";

// TOSSI Agents > Copilot (operator 2026-12-08: "the full chat and history, enterprise grade"): every conversation with
// TOSSI Copilot that the NMS keeps. A user sees their own; an admin sees everyone's. Each opens in full: what was asked
// and from which page, the steps the copilot took, its answer, every proposed fix and what became of it (who confirmed
// or dismissed it, when, the result). Its owner continues it in the panel, renames or pins it; its owner or an admin
// deletes it; anyone who may read it exports it. Kept until deleted.
import { Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { Card, Empty, PageHead, Toast, ago, stamp, stampZ } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { Icon } from "@/components/tossi/Icon";
import { AnswerView, CopilotBot, FeedbackButtons } from "@/components/tossi/copilot/parts";
import { openInCopilot } from "@/components/tossi/copilot/Copilot";
import {
  byDay, deleteConversation, exportConversation, fromServer, getConversation, listConversations, newSession, patchConversation,
  sendFeedback, type Conversation, type ListAnswer, type Message,
} from "@/utils/copilot";

const SUB = "Every conversation with TOSSI Copilot: what was asked, what it did and what became of each fix.";
const DAY = 86_400_000;
const PERIODS: [string, string, number][] = [["any", "Any time", 0], ["1", "Today", 1], ["7", "Last 7 days", 7], ["30", "Last 30 days", 30], ["90", "Last 90 days", 90]];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

function ListPane({ me, admin, selected, onSelect }: { me: string; admin: boolean; selected: string | null; onSelect: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [typed, setTyped] = useState("");
  const [period, setPeriod] = useState("any");
  const [changes, setChanges] = useState(false);
  // admins: everyone's by default, or one user's
  const [owner, setOwner] = useState(admin ? "" : me);
  const [extra, setExtra] = useState<Conversation[]>([]);
  const [next, setNext] = useState<ListAnswer["next"]>(null);
  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(t);
  }, [typed]);
  const days = PERIODS.find(([k]) => k === period)?.[2] ?? 0;
  const from = days ? new Date(new Date().setHours(0, 0, 0, 0)).getTime() - (days - 1) * DAY : undefined;
  const key = ["copilot", "list", owner, q, period, changes];
  const list = useQuery({
    queryKey: key,
    queryFn: () => listConversations({ owner: owner || undefined, q: q || undefined, from, changes }),
    refetchInterval: 15_000,
  });
  useEffect(() => {
    setExtra([]);
    setNext(list.data?.next ?? null);
  }, [list.data]);
  const more = async () => {
    if (!next) return;
    const r = await listConversations({ owner: owner || undefined, q: q || undefined, from, changes, ...next });
    if (r.ok) {
      setExtra((x) => [...x, ...(r.items ?? [])]);
      setNext(r.next ?? null);
    }
  };
  const data = list.data;
  const pinned = data?.pinned ?? [];
  const items = [...(data?.items ?? []), ...extra];
  const groups = byDay(items);
  const others = owner === "" && admin;
  const row = (c: Conversation) => (
    <li key={c.id}>
      <button type="button" className={`t-copl-row${c.id === selected ? " is-on" : ""}`} onClick={() => onSelect(c.id)} aria-current={c.id === selected ? "true" : undefined}>
        <span className="t-copl-row__title">{c.title}</span>
        <span className="t-copl-row__meta">
          {[others && c.owner !== me ? c.owner : "", c.running ? "Working now" : ago(new Date(c.updated).toISOString()), plural(c.questions, "question"),
            c.changes ? plural(c.changes, "change") : ""].filter(Boolean).join(", ")}
        </span>
      </button>
    </li>
  );
  if (data && !data.ok && data.code === "not-kept")
    return (
      <Empty icon="info" title="Conversations are not kept on this NMS">
        Its database is not available, so each conversation stays in the panel only until the page is left.
      </Empty>
    );
  return (
    <div className="t-copl-list">
      <div className="t-copl-filters">
        <input type="search" className="t-input" placeholder="Search titles, questions and answers" value={typed} onChange={(e) => setTyped(e.target.value)}
          aria-label="Search conversations" />
        <div className="t-copl-filters__row">
          <select className="t-input" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Last active">
            {PERIODS.map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
          {admin && (
            <select className="t-input" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Whose conversations">
              <option value="">Everyone</option>
              <option value={me}>Mine</option>
              {(data?.owners ?? []).filter((o) => o !== me).map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          )}
          <label className="t-copl-check">
            <input type="checkbox" checked={changes} onChange={(e) => setChanges(e.target.checked)} />
            Made changes
          </label>
        </div>
      </div>
      {list.isLoading && (
        <div className="t-copl-note">
          <Icon.spinner size={14} /> Reading the conversations
        </div>
      )}
      {data && !data.ok && <div className="t-copl-note is-bad">{data.error || "The conversations could not be read"}</div>}
      {list.isError && <div className="t-copl-note is-bad">The NMS did not answer. The list tries again in a few seconds.</div>}
      {data?.ok && !pinned.length && !items.length && (
        <div className="t-copl-note">{q || changes || period !== "any" ? "No conversation matches." : "No conversations yet. Ask TOSSI Copilot from any page."}</div>
      )}
      <div className="t-copl-scroll">
        {pinned.length > 0 && (
          <section>
            <h3 className="t-copl-day">Pinned</h3>
            <ul className="t-copl-rows">{pinned.map(row)}</ul>
          </section>
        )}
        {groups.map((g) => (
          <section key={g.label}>
            <h3 className="t-copl-day">{g.label}</h3>
            <ul className="t-copl-rows">{g.items.map(row)}</ul>
          </section>
        ))}
        {next && (
          <button type="button" className="t-btn t-btn--ghost t-btn--sm t-copl-more" onClick={more}>
            Show earlier conversations
          </button>
        )}
      </div>
    </div>
  );
}

function Transcript({ id, admin, onGone, say }: { id: string; admin: boolean; onGone: () => void; say: (t: string) => void }) {
  const qc = useQueryClient();
  const conv = useQuery({
    queryKey: ["copilot", "conversation", id],
    queryFn: () => getConversation(id),
    // a conversation still working is read again until its answer is in
    refetchInterval: (q) => (q.state.data?.conversation?.running ? 3000 : false),
  });
  const [renaming, setRenaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const d = conv.data;
  const c = d?.conversation;
  const msgs: Message[] = useMemo(() => (d?.messages ?? []).map(fromServer), [d]);
  const mine = !!d?.mine;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["copilot", "conversation", id] });
    qc.invalidateQueries({ queryKey: ["copilot", "list"] });
  };
  if (conv.isLoading)
    return (
      <div className="t-copl-note">
        <Icon.spinner size={14} /> Reading the conversation
      </div>
    );
  if (!d?.ok || !c)
    return (
      <Empty icon="info" title={d?.code === "none" ? "No such conversation" : "The conversation could not be read"}>
        {d?.code === "none" ? "It was deleted, or it is another user's." : d?.error || "The NMS did not answer. Try again in a moment."}
      </Empty>
    );
  const rename = async () => {
    const t = (renaming ?? "").trim();
    setRenaming(null);
    if (!t || t === c.title) return;
    const r = await patchConversation(c.id, { title: t });
    if (!r.ok) say(r.error || "The name was not changed");
    refresh();
  };
  const pin = async () => {
    const r = await patchConversation(c.id, { pinned: !c.pinned });
    if (!r.ok) say(r.error || "Not changed");
    refresh();
  };
  const exp = async (format: "md" | "json") => {
    setBusy(true);
    try {
      await exportConversation(c.id, format);
    } catch (e) {
      say(`Not exported: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const rate = async (m: Message, up: boolean | null) => {
    await sendFeedback(c.id, m.id, up).catch(() => {});
    refresh();
  };
  const changes = msgs.reduce((n, m) => n + Object.values(m.decided ?? {}).filter((x) => x.ok).length, 0);
  return (
    <div className="t-copl-conv">
      <header className="t-copl-head">
        <div className="t-copl-head__text">
          {renaming !== null ? (
            <input className="t-input t-copl-rename" autoFocus value={renaming} maxLength={120} aria-label="Conversation name"
              onChange={(e) => setRenaming(e.target.value)} onBlur={rename}
              onKeyDown={(e) => {
                if (e.key === "Enter") rename();
                if (e.key === "Escape") setRenaming(null);
              }} />
          ) : (
            <h2 className="t-copl-title">
              {c.title}
              {mine && (
                <button type="button" className="t-copl-rename-btn" onClick={() => setRenaming(c.title)} title="Give it a name of your own">
                  Rename
                </button>
              )}
            </h2>
          )}
          <p className="t-copl-meta">
            {`${mine ? "Yours" : `${c.owner}'s`}, started ${stampZ(c.created)}. Last activity ${ago(new Date(c.updated).toISOString())}. `}
            {`${plural(c.questions, "question")}, ${plural(c.changes, "change")} made.`}
            {c.pages.length > 0 && ` Asked from ${and(c.pages)}.`}
            {c.imported && " Brought in from the browser it was first kept in."}
          </p>
        </div>
        <div className="t-copl-acts">
          {mine && (
            <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={() => openInCopilot(c.id)} disabled={c.running}
              title={c.running ? "It is still working on an answer" : "Open it in the copilot panel and ask more"}>
              Continue
            </button>
          )}
          {mine && (
            <button type="button" className="t-btn t-btn--sm" onClick={pin}>
              {c.pinned ? "Unpin" : "Pin"}
            </button>
          )}
          <button type="button" className="t-btn t-btn--sm" disabled={busy} onClick={() => exp("md")} title="A Markdown document of the conversation">
            <Icon.download size={14} /> Markdown
          </button>
          <button type="button" className="t-btn t-btn--sm" disabled={busy} onClick={() => exp("json")} title="Every message and fix as JSON">
            <Icon.download size={14} /> JSON
          </button>
          {(mine || admin) && (
            <ConfirmAction label="Delete" question={`Delete "${c.title}"?`}
              detail={`${mine ? "It" : `${c.owner}'s conversation`} is removed for good. Changes it made stay in Agents, Changes. The deletion is logged.`}
              yes="Yes, delete it"
              onConfirm={async () => {
                const r = await deleteConversation(c.id);
                if (!r.ok) return say(r.error || "Not deleted");
                say("Conversation deleted");
                qc.invalidateQueries({ queryKey: ["copilot", "list"] });
                onGone();
              }} />
          )}
        </div>
      </header>
      <ol className="t-copl-msgs">
        {msgs.map((m) =>
          m.role === "user" ? (
            <li key={m.id} className="t-copl-q">
              <div className="t-copl-q__who">
                <b>{c.owner}</b>
                {` asked${m.page ? ` on ${m.page}` : ""}, ${stamp(m.at)}`}
              </div>
              <div className="t-copl-q__text">{m.text}</div>
            </li>
          ) : (
            <li key={m.id} className="t-copl-a">
              <div className="t-copl-a__who">
                <CopilotBot size={22} />
                <span><b>TOSSI Copilot</b>{m.view?.took_s ? `, answered in ${Math.round(m.view.took_s)} s` : ""}</span>
                {m.state === "interrupted" && <span className="t-copl-tag">Interrupted</span>}
              </div>
              <AnswerView m={m} actions={
                m.text && !m.failed && m.state !== "running" ? (
                  <div className="t-cop-a__acts">
                    <FeedbackButtons value={m.feedback} readOnly={!mine} onSet={(up) => rate(m, up)} />
                  </div>
                ) : null
              } />
            </li>
          ),
        )}
      </ol>
      {changes > 0 && <p className="t-copl-foot">Each change confirmed here is also in Agents, Changes, with its checks and its undo.</p>}
    </div>
  );
}

function CopilotInner() {
  const { user } = useAuth();
  const me = user?.username || "operator";
  const admin = user?.role === 1;
  const router = useRouter();
  const sp = useSearchParams();
  const selected = sp.get("c");
  const [toast, setToast] = useState<string | null>(null);
  const select = (id: string | null) => router.replace(id ? `/agents/copilot?c=${encodeURIComponent(id)}` : "/agents/copilot", { scroll: false });
  return (
    <>
      <PageHead title="Copilot" sub={SUB} actions={
        <button type="button" className="t-btn t-btn--primary" onClick={() => openInCopilot(newSession())}>
          New conversation
        </button>
      } />
      <div className="t-copl">
        <Card className="t-copl__list">
          <ListPane me={me} admin={admin} selected={selected} onSelect={select} />
        </Card>
        <Card className="t-copl__view">
          {selected ? (
            <Transcript key={selected} id={selected} admin={admin} onGone={() => select(null)} say={setToast} />
          ) : (
            <Empty icon="ask" title="Select a conversation">
              {admin ? "You see every user's conversations. " : "You see your own conversations. "}
              Each opens in full: what was asked, the steps the copilot took, its answer and what became of each fix.
            </Empty>
          )}
        </Card>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}

export default function CopilotHistoryPage() {
  return (
    <Suspense fallback={null}>
      <CopilotInner />
    </Suspense>
  );
}
