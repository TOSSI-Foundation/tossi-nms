// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// TOSSI Agents > Copilot (operator 2026-12-08): chat with TOSSI Copilot here, and read every conversation the NMS keeps.
// The conversations on the left (a user's own; an admin's, everyone's); the one open on the right, with the box to ask
// in: a new conversation, or one of the user's own continued. Another user's conversation is read only. Each shows what
// was asked and from which page, the steps the copilot took, its answer and what became of each fix. Its owner renames
// or pins it; its owner or an admin deletes it; anyone who may read it exports it. Kept until deleted.
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/utils/auth";
import { Empty, PageHead, Toast, ago, stampZ } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { Icon } from "@/components/tossi/Icon";
import { Menu } from "@/components/tossi/Menu";
import { Composer, Turns, type ComposerHandle } from "@/components/tossi/copilot/ChatThread";
import { useCopilotChat } from "@/components/tossi/copilot/useChat";
import { byDay, deleteConversation, exportConversation, listConversations, patchConversation, type Conversation, type ListAnswer } from "@/utils/copilot";

const SUB = "Ask TOSSI Copilot, continue an earlier conversation, and read everything it has said and done.";
const DAY = 86_400_000;
const PERIODS: [string, string, number][] = [["any", "Any time", 0], ["1", "Today", 1], ["7", "Last 7 days", 7], ["30", "Last 30 days", 30], ["90", "Last 90 days", 90]];
const START = ["Is my network healthy?", "What needs my attention?", "Why did the last deploy fail?", "Explain the open incidents"];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** a sine wave across `w` (two of its periods), as an SVG path: drawn twice as wide as shown, so it can drift by one period */
function wave(w: number, cy: number, amp: number, phase: number, period = 180) {
  let d = "";
  for (let x = 0; x <= w; x += 4) d += `${x ? "L" : "M"}${x},${(cy + amp * Math.sin((2 * Math.PI * x) / period + phase)).toFixed(2)}`;
  return d;
}
// the welcome's figure (operator 2026-12-08: "simple graphics, elegant, think of Ericsson and Nokia"): signal waves
// drifting slowly, each at its own pace, over a faint grid of points; they fade out at both ends
const WAVES: { amp: number; phase: number; width: number; op: number; s: number }[] = [
  { amp: 26, phase: 0, width: 1.6, op: 0.95, s: 16 },
  { amp: 18, phase: 1.3, width: 1.1, op: 0.7, s: 22 },
  { amp: 34, phase: 2.4, width: 0.8, op: 0.45, s: 30 },
  { amp: 12, phase: 3.6, width: 0.8, op: 0.5, s: 12 },
];
function Waves() {
  return (
    <svg className="t-copo" viewBox="0 0 360 150" aria-hidden>
      <defs>
        <linearGradient id="copo-line" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0%" stopColor="#6543a4" />
          <stop offset="100%" stopColor="#2f6fd0" />
        </linearGradient>
        <linearGradient id="copo-fade" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0%" stopColor="#000" />
          <stop offset="22%" stopColor="#fff" />
          <stop offset="78%" stopColor="#fff" />
          <stop offset="100%" stopColor="#000" />
        </linearGradient>
        <mask id="copo-mask">
          <rect width="360" height="150" fill="url(#copo-fade)" />
        </mask>
        <pattern id="copo-dots" width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="6" cy="6" r="0.9" fill="#cdc4e3" />
        </pattern>
      </defs>
      <g mask="url(#copo-mask)">
        <rect width="360" height="150" fill="url(#copo-dots)" opacity="0.7" />
        {WAVES.map((w, i) => (
          <g key={i} className="t-copo__drift" style={{ animationDuration: `${w.s}s` }}>
            <path d={wave(540, 75, w.amp, w.phase)} fill="none" stroke="url(#copo-line)" strokeWidth={w.width} strokeOpacity={w.op} strokeLinecap="round" />
          </g>
        ))}
      </g>
    </svg>
  );
}

// who a conversation is of, at a glance (admins see everyone's): an initial on a muted tone of its own, the caller's in violet
const TONES = ["#e3ecf6", "#e5f2ee", "#f6ece2", "#eeeaf6", "#f4e6ec", "#ecf0e2"];
function Who({ name, me }: { name: string; me: boolean }) {
  const tone = me ? "#ece6f7" : TONES[name.split("").reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % TONES.length];
  return (
    <span className={`t-copr-who${me ? " is-me" : ""}`} style={{ background: tone }} title={me ? "Yours" : name} aria-hidden>
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

function Rail({ me, admin, selected, onSelect, onNew }: { me: string; admin: boolean; selected: string | null; onSelect: (id: string) => void; onNew: () => void }) {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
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
  const list = useQuery({
    queryKey: ["copilot", "list", owner, q, period, changes],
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
  const total = pinned.length + items.length;
  const filtered = !!(q || changes || period !== "any" || (admin && owner));
  const row = (c: Conversation) => (
    <li key={c.id}>
      <button type="button" className={`t-copr-row${c.id === selected ? " is-on" : ""}${admin ? " has-who" : ""}`} onClick={() => onSelect(c.id)}
        aria-current={c.id === selected ? "true" : undefined}>
        {admin && <Who name={c.owner} me={c.owner === me} />}
        <span className="t-copr-row__title">{c.title}</span>
        <span className="t-copr-row__meta">
          {c.running && <span className="t-copr-live" aria-hidden />}
          {[admin && c.owner !== me ? c.owner : "", c.running ? "Working now" : ago(new Date(c.updated).toISOString()), plural(c.questions, "question"),
            c.changes ? plural(c.changes, "change") : ""].filter(Boolean).join(", ")}
        </span>
      </button>
    </li>
  );
  return (
    <div className="t-copr">
      <div className="t-copr__head">
        <h2 className="t-copr__title">
          Conversations{data?.ok ? <span className="t-copr__count">{next ? `${total}+` : total}</span> : null}
        </h2>
        <button type="button" className="t-btn t-btn--primary t-btn--sm" onClick={onNew}>
          <Icon.plus size={14} /> New chat
        </button>
      </div>
      <div className="t-copr__filters">
        <label className="t-copr__search">
          <Icon.search size={15} />
          <input type="search" placeholder="Search titles, questions and answers" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Search conversations" />
        </label>
        <div className="t-copr__row">
          <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Last active">
            {PERIODS.map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
          {admin && (
            <select value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Whose conversations">
              <option value="">Everyone</option>
              <option value={me}>Mine</option>
              {(data?.owners ?? []).filter((o) => o !== me).map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          )}
          <button type="button" className={`t-copr__chip${changes ? " is-on" : ""}`} aria-pressed={changes} onClick={() => setChanges(!changes)}
            title="Only conversations in which something was changed">
            Made changes
          </button>
        </div>
      </div>
      <div className="t-copr__list">
        {data && !data.ok && data.code === "not-kept" && (
          <p className="t-copr__note">Conversations are not kept on this NMS: its database is not available. A chat here lasts until the page is left.</p>
        )}
        {data && !data.ok && data.code !== "not-kept" && <p className="t-copr__note is-bad">{data.error || "The conversations could not be read"}</p>}
        {list.isError && <p className="t-copr__note is-bad">The NMS did not answer. The list tries again in a few seconds.</p>}
        {list.isLoading && (
          <p className="t-copr__note">
            <Icon.spinner size={14} /> Reading the conversations
          </p>
        )}
        {data?.ok && total === 0 && (
          <p className="t-copr__note">{filtered ? "No conversation matches these filters." : "No conversations yet. Start one with New chat, or from the copilot on any page."}</p>
        )}
        {pinned.length > 0 && (
          <section>
            <h3 className="t-copr__day">Pinned</h3>
            <ul className="t-copr__rows">{pinned.map(row)}</ul>
          </section>
        )}
        {groups.map((g) => (
          <section key={g.label}>
            <h3 className="t-copr__day">{g.label}</h3>
            <ul className="t-copr__rows">{g.items.map(row)}</ul>
          </section>
        ))}
        {next && (
          <button type="button" className="t-btn t-btn--ghost t-btn--sm t-copr__more" onClick={more}>
            Show earlier conversations
          </button>
        )}
      </div>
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
  const qc = useQueryClient();
  const [toast, setToast] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<ComposerHandle | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const page = useCallback(() => ({ path: "/agents/copilot", title: "Copilot", text: "" }), []);
  const sessionRef = useRef("");
  const reread = useRef<(id: string) => void>(() => {});
  const chat = useCopilotChat({
    who: me,
    page,
    // what was asked or decided shows in the list at once; the open conversation's name and counts are read again
    onChange: () => {
      qc.invalidateQueries({ queryKey: ["copilot", "list"] });
      if (sessionRef.current) reread.current(sessionRef.current);
    },
  });
  sessionRef.current = chat.session;
  reread.current = (id) => chat.open(id, true);
  const { session, conv, mine, messages, turn, loading } = chat;
  const select = useCallback((id: string | null) => router.replace(id ? `/agents/copilot?c=${encodeURIComponent(id)}` : "/agents/copilot", { scroll: false }), [router]);

  // the address says which conversation is open; none: a new one, ready to ask
  useEffect(() => {
    setRenaming(null);
    if (selected) {
      if (selected !== sessionRef.current) chat.open(selected);
    } else if (!chat.turn) {
      chat.startNew();
      setTimeout(() => input.current?.focus(), 30);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  // another user's conversation that is still working: read again until its answer is in
  useEffect(() => {
    if (!selected || mine || !conv?.running) return;
    const t = setInterval(() => chat.open(selected, true), 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, mine, conv?.running]);
  // new content scrolls into view when the reader is at the end already
  useEffect(() => {
    const b = scroller.current;
    if (b && b.scrollHeight - b.scrollTop - b.clientHeight < 200) endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, turn]);
  useEffect(() => {
    setTimeout(() => endRef.current?.scrollIntoView({ block: "end" }), 30);
  }, [session, loading]);

  const say = setToast;
  const rename = async () => {
    const t = (renaming ?? "").trim();
    setRenaming(null);
    if (!conv || !t || t === conv.title) return;
    const r = await patchConversation(conv.id, { title: t });
    if (!r.ok) say(r.error || "The name was not changed");
    chat.open(conv.id, true);
    qc.invalidateQueries({ queryKey: ["copilot", "list"] });
  };
  const pin = async () => {
    if (!conv) return;
    const r = await patchConversation(conv.id, { pinned: !conv.pinned });
    if (!r.ok) say(r.error || "Not changed");
    chat.open(conv.id, true);
    qc.invalidateQueries({ queryKey: ["copilot", "list"] });
  };
  const exp = async (format: "md" | "json") => {
    if (!conv) return;
    setBusy(true);
    try {
      await exportConversation(conv.id, format);
    } catch (e) {
      say(`Not exported: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  // the first question of a new conversation: the address names it, so it is the one open in the list
  const named = () => setTimeout(() => select(sessionRef.current), 0);

  const fresh = !selected; // a new conversation, nothing asked yet
  const missing = !!selected && !loading && !conv && messages.length === 0 && !turn && chat.kept !== null;
  return (
    <>
      <PageHead title="Copilot" sub={SUB} />
      <div className="t-copw">
        <aside className="t-copw__rail">
          <Rail me={me} admin={admin} selected={selected} onSelect={select} onNew={() => (selected ? select(null) : input.current?.focus())} />
        </aside>
        <section className="t-copw__main" aria-label={conv ? conv.title : "New conversation"}>
          {conv && (
            <header className="t-copw__head">
              <div className="t-copw__headtext">
                {renaming !== null ? (
                  <input className="t-copw__rename" autoFocus value={renaming} maxLength={120} aria-label="Conversation name"
                    onChange={(e) => setRenaming(e.target.value)} onBlur={rename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") rename();
                      if (e.key === "Escape") setRenaming(null);
                    }} />
                ) : (
                  <h2 className="t-copw__title">{conv.title}</h2>
                )}
                <ul className="t-copw__facts">
                  <li className={mine ? "is-mine" : ""}>{mine ? "Yours" : `${conv.owner}'s`}</li>
                  <li>{`Started ${stampZ(conv.created)}`}</li>
                  <li>{`Last active ${ago(new Date(conv.updated).toISOString())}`}</li>
                  <li>{plural(conv.questions, "question")}</li>
                  <li className={conv.changes ? "is-changes" : ""}>{conv.changes ? `${plural(conv.changes, "change")} made` : "No changes"}</li>
                  {conv.pages.length > 0 && <li>{`Asked from ${and(conv.pages)}`}</li>}
                </ul>
              </div>
              <div className="t-copw__acts">
                <div className="t-copw__tools" role="group" aria-label="This conversation">
                  {mine && (
                    <button type="button" onClick={() => setRenaming(conv.title)}>
                      Rename
                    </button>
                  )}
                  {mine && (
                    <button type="button" onClick={pin} aria-pressed={conv.pinned}>
                      {conv.pinned ? "Unpin" : "Pin"}
                    </button>
                  )}
                  <Menu title="Export this conversation" width={260}
                    button={(open, toggle) => (
                      <button type="button" className={open ? "is-open" : ""} aria-expanded={open} onClick={toggle} disabled={busy}>
                        <Icon.download size={14} /> Export
                      </button>
                    )}>
                    {(close) => (
                      <>
                        <button type="button" className="t-popover__item" onClick={() => { close(); exp("md"); }}>A Markdown document</button>
                        <button type="button" className="t-popover__item" onClick={() => { close(); exp("json"); }}>Every message and fix, as JSON</button>
                      </>
                    )}
                  </Menu>
                </div>
                {(mine || admin) && (
                  <ConfirmAction label="Delete" className="t-btn t-btn--sm t-copw__delete" question={`Delete "${conv.title}"?`}
                    detail={`${mine ? "It" : `${conv.owner}'s conversation`} is removed for good. Changes it made stay in Agents, Changes. The deletion is logged.`}
                    yes="Yes, delete it" disabled={!!turn}
                    onConfirm={async () => {
                      const r = await deleteConversation(conv.id);
                      if (!r.ok) return say(r.error || "Not deleted");
                      say("Conversation deleted");
                      qc.invalidateQueries({ queryKey: ["copilot", "list"] });
                      select(null);
                    }} />
                )}
              </div>
            </header>
          )}

          <div className="t-copw__scroll" ref={scroller} aria-live="polite">
            {loading && (
              <p className="t-copr__note">
                <Icon.spinner size={14} /> Reading the conversation
              </p>
            )}
            {missing && (
              <Empty icon="info" title="No such conversation" action={<button type="button" className="t-btn t-btn--sm" onClick={() => select(null)}>Start a new chat</button>}>
                It was deleted, or it is another user&apos;s.
              </Empty>
            )}
            {fresh && messages.length === 0 && (
              <div className="t-copw__welcome">
                <Waves />
                <h2>Ask TOSSI Copilot</h2>
                <p>It reads the network, the deploy agents and TOSSI Agents. It finds out why something failed, fixes it, and asks you before it changes anything.</p>
                <div className="t-cop-sugg">
                  {START.map((s) => (
                    <button key={s} type="button" onClick={() => { chat.ask(s); named(); }}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!loading && messages.length > 0 && (
              <div className="t-copw__thread">
                <Turns chat={chat} admin={admin} owner={conv?.owner ?? me} />
                <div ref={endRef} />
              </div>
            )}
          </div>

          {!missing && !loading && (mine || fresh ? (
            <div className="t-copw__compose">
              <Composer ref={input} chat={chat} admin={admin} big placeholder={fresh ? "Ask anything about your network" : "Ask a follow-up, or say what to fix"}
                onSent={() => fresh && named()} />
            </div>
          ) : conv ? (
            <div className="t-copw__readonly">
              <Icon.info size={15} /> {`This is ${conv.owner}'s conversation. You can read and export it; only ${conv.owner} can continue it.`}
            </div>
          ) : null)}
        </section>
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
