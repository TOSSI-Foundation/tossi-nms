// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// The copilot ("TOSSI Copilot", on every page): what the page shows, sent with each question, and the calls to the NMS's
// /api/copilot (which relays to TOSSI Agents, where the copilot thinks and fixes). Operator 2026-12-06.
// The conversations are kept by the NMS (operator 2026-12-08, backend copilot_history.go): each user's own, admins read
// all, kept until deleted. The browser keeps only which conversation is open.

export type Step = { kind: "read" | "auto"; tool: string; label: string; state: "running" | "ok" | "failed"; note?: string; why?: string };
export type Proposal = {
  id: string;
  tool: string;
  runner: "agents" | "nms";
  args: Record<string, unknown>;
  label: string;
  why?: string;
  note?: string;
  invalid?: string;
};
export type TurnView = {
  state: "running" | "done" | "failed";
  steps: Step[];
  answer: string;
  error?: string | null;
  proposals: Proposal[];
  took_s?: number;
};
/** what became of a proposed fix: confirmed (ok and the result) or dismissed, by whom and when */
export type Decision = { ok?: boolean; text?: string; dismissed?: boolean; by?: string; at?: number };
export type Feedback = { up: boolean; by?: string; at?: number; note?: string } | null;
/** one message of the conversation; an assistant's carries what it read, fixed and proposes */
export type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  page?: string;
  path?: string;
  turn?: string;
  /** an answer: running | done | failed | interrupted */
  state?: string;
  view?: TurnView;
  failed?: { code?: string; error: string };
  decided?: Record<string, Decision>;
  feedback?: Feedback;
};
/** a kept conversation, as listed */
export type Conversation = {
  id: string;
  owner: string;
  title: string;
  title_set?: boolean;
  pinned: boolean;
  created: number;
  updated: number;
  questions: number;
  changes: number;
  pages: string[];
  running: boolean;
  imported?: boolean;
};
export type PageContext = { path: string; title: string; text: string };

const PAGE_CHARS = 8000;
const WINDOW_CHARS = 3000;

function token(): string {
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|;\s*)user_token=([^;]+)/) : null;
  return m ? decodeURIComponent(m[1]) : "";
}

async function call<T>(method: string, path: string, body?: unknown, timeoutMs = 40000): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: { Authorization: "Bearer " + token(), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  let j: unknown = null;
  try {
    j = await r.json();
  } catch {
    /* not JSON: said below */
  }
  if (!j || typeof j !== "object") throw new Error(`the NMS answered ${r.status}`);
  return j as T;
}

export type StartAnswer = {
  ok: boolean; turn?: string; session?: string; view?: TurnView; code?: string; error?: string;
  /** the conversation is kept, and the ids its question and answer are kept under */
  kept?: boolean; messages?: { question: string; answer: string };
};
export const startTurn = (body: { message: string; history: { role: string; content: string }[]; page: PageContext; session: string; auto: boolean }) =>
  call<StartAnswer>("POST", "/api/copilot", body);
export const readTurn = (id: string) => call<TurnView & { ok: boolean; code?: string; error?: string }>("GET", `/api/copilot/turn/${id}`);
export const stopTurn = (id: string) => call<{ ok: boolean }>("POST", `/api/copilot/turn/${id}/stop`, {});
export const applyProposal = (session: string, message: string, p: Proposal) =>
  call<{ ok: boolean; done?: string; error?: string }>("POST", "/api/copilot/apply", { session, message, proposal: p.id, runner: p.runner, tool: p.tool, args: p.args }, 95000);
export const dismissProposal = (session: string, message: string, proposal: string) =>
  call<{ ok: boolean; error?: string }>("POST", "/api/copilot/dismiss", { session, message, proposal });
export const sendFeedback = (session: string, message: string, up: boolean | null) =>
  call<{ ok: boolean; feedback?: Feedback; error?: string }>("POST", "/api/copilot/feedback", { session, message, up });

// ---- the kept conversations ----
export type ListQuery = { q?: string; owner?: string; from?: number; to?: number; changes?: boolean; before?: number; before_id?: string; limit?: number };
export type ListAnswer = {
  ok: boolean; code?: string; error?: string;
  pinned?: Conversation[]; items?: Conversation[]; next?: { before: number; before_id: string } | null; owners?: string[];
};
export function listConversations(q: ListQuery = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "" && v !== false) p.set(k, v === true ? "1" : String(v));
  const qs = p.toString();
  return call<ListAnswer>("GET", `/api/copilot/conversations${qs ? `?${qs}` : ""}`);
}
export type ConversationAnswer = { ok: boolean; code?: string; error?: string; conversation?: Conversation; messages?: ServerMessage[]; mine?: boolean };
export const getConversation = (id: string) => call<ConversationAnswer>("GET", `/api/copilot/conversations/${encodeURIComponent(id)}`);
export const patchConversation = (id: string, body: { title?: string; pinned?: boolean }) =>
  call<{ ok: boolean; error?: string; conversation?: Conversation }>("PATCH", `/api/copilot/conversations/${encodeURIComponent(id)}`, body);
export const deleteConversation = (id: string) => call<{ ok: boolean; error?: string }>("DELETE", `/api/copilot/conversations/${encodeURIComponent(id)}`);
export const importConversation = (session: string, messages: Message[]) =>
  call<{ ok: boolean; already?: boolean; error?: string }>("POST", "/api/copilot/import", { session, messages });
/** a conversation saved as a file (Markdown or JSON), with the caller's sign-in */
export async function exportConversation(id: string, format: "md" | "json") {
  const r = await fetch(`/api/copilot/conversations/${encodeURIComponent(id)}/export?format=${format}`, { headers: { Authorization: "Bearer " + token() } });
  if (!r.ok) throw new Error(`the NMS answered ${r.status}`);
  const name = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") ?? "")?.[1] ?? `tossi-copilot.${format}`;
  const url = URL.createObjectURL(await r.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** a message as the NMS keeps it */
export type ServerMessage = {
  id: string; role: "user" | "assistant"; text: string; at: number; page?: string; path?: string; turn?: string; state?: string;
  view?: Partial<TurnView> & Record<string, unknown>; failed?: { code?: string; error?: string }; decided?: Record<string, Decision>; feedback?: Feedback;
};
export function fromServer(m: ServerMessage): Message {
  const view = m.view
    ? ({ state: (m.view.state as TurnView["state"]) ?? "done", steps: m.view.steps ?? [], answer: m.view.answer ?? "", error: m.view.error ?? null,
      proposals: m.view.proposals ?? [], took_s: m.view.took_s } as TurnView)
    : undefined;
  return {
    id: m.id, role: m.role, text: m.text ?? "", at: m.at, page: m.page, path: m.path, turn: m.turn, state: m.state, view,
    failed: m.failed ? { code: m.failed.code, error: m.failed.error || "the copilot stopped" } : undefined,
    decided: m.decided, feedback: m.feedback ?? null,
  };
}

/** the conversations by when they were last active: Today, Yesterday, Previous 7 days, then by month */
export function byDay<T extends { updated: number }>(items: T[], now = Date.now()): { label: string; items: T[] }[] {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const start = day.getTime(), D = 86400000;
  const out: { label: string; items: T[] }[] = [];
  const put = (label: string, it: T) => {
    const g = out.at(-1);
    if (g && g.label === label) g.items.push(it);
    else out.push({ label, items: [it] });
  };
  for (const it of [...items].sort((a, b) => b.updated - a.updated)) {
    const t = it.updated;
    put(t >= start ? "Today" : t >= start - D ? "Yesterday" : t >= start - 7 * D ? "Previous 7 days"
      : new Date(t).toLocaleDateString("en-GB", { month: "long", year: "numeric" }), it);
  }
  return out;
}

// a SIM key or OPc (32 hex digits) and longer secrets never leave the page, even when an admin has one on screen
const SECRET = /\b[0-9a-fA-F]{32,}\b/g;
export const masked = (s: string) => s.replace(SECRET, "[hidden]");

/** what the operator sees now: the page's title and visible text, and an open window (a drawer) if there is one. Parts
 *  marked data-copilot-skip (the copilot itself, an input being typed into) are left out. */
export function pageContext(path: string, title: string): PageContext {
  if (typeof document === "undefined") return { path, title, text: "" };
  const main = document.getElementById("t-main");
  let text = main?.innerText ?? "";
  document.querySelectorAll<HTMLElement>("#t-main [data-copilot-skip]").forEach((el) => {
    const t = el.innerText;
    if (t) text = text.replace(t, "");
  });
  const windows = Array.from(document.querySelectorAll<HTMLElement>("[role=dialog]"))
    .filter((d) => !d.closest("[data-copilot-skip]"))
    .map((d) => d.innerText.trim())
    .filter(Boolean);
  let out = text.replace(/\n{3,}/g, "\n\n").trim().slice(0, PAGE_CHARS);
  if (windows.length) out += "\n\nOPEN WINDOW:\n" + windows.join("\n\n").slice(0, WINDOW_CHARS);
  return { path, title, text: masked(out) };
}

/** a failed deploy on the page in front of the operator: the copilot offers to take over */
export function failedDeploy(path: string): string | null {
  if (typeof document === "undefined") return null;
  const text = document.getElementById("t-main")?.innerText ?? "";
  // any page that says a deploy stopped (the Overview's banner, a product's page)
  const said = text.match(/[^\n]*\bthe last deploy\b[^\n]{0,60}\bstopped\b[^\n]*/i);
  if (said) return said[0].trim().slice(0, 160);
  // the deploy pages only (TOSSI Core, TOSSI RAN, SMO, Near-RT RIC): elsewhere "failed" is a check or a test, not a deploy
  if (!/^\/(deploy|core\/deploy|ran\/deploy|smo\/deploy|ric\/deploy)\b/.test(path)) return null;
  const m = text.match(/[^\n]*(the last deploy stopped|stopped: [^\n]{3,}|deploy(?:ment)? failed|failed to deploy|deploy[^\n]{0,40}\bfailing\b)[^\n]*/i);
  return m ? m[0].trim().slice(0, 160) : null;
}

// what the browser keeps: which conversation is open and the auto-fix choice (an earlier NMS kept the whole
// conversation here, under KEY: brought into the NMS once, then removed)
const KEY = "tossi-copilot";
const CURRENT = "tossi-copilot-current";
export type Saved = { session: string; messages: Message[]; auto: boolean };
export function loadCurrent(user: string): { session: string; auto: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(`${CURRENT}:${user}`) || "null");
    if (v && typeof v.session === "string") return { session: v.session, auto: v.auto !== false };
  } catch {
    /* storage off: a new conversation */
  }
  return { session: newSession(), auto: true };
}
export function saveCurrent(user: string, v: { session: string; auto: boolean }) {
  try {
    localStorage.setItem(`${CURRENT}:${user}`, JSON.stringify(v));
  } catch {
    /* a private window: the open conversation is only not remembered */
  }
}
/** the conversation an earlier NMS kept in this browser, if any, and its removal once the NMS has it */
export function legacy(user: string): Saved | null {
  try {
    const v = JSON.parse(localStorage.getItem(`${KEY}:${user}`) || "null");
    if (v && typeof v.session === "string" && Array.isArray(v.messages) && v.messages.length) return { auto: true, ...v };
  } catch {
    /* nothing to bring in */
  }
  return null;
}
export const dropLegacy = (user: string) => {
  try {
    localStorage.removeItem(`${KEY}:${user}`);
  } catch {
    /* nothing */
  }
};

export const newSession = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** the earlier turns, as the model reads them: what was asked and answered (and what an admin confirmed) */
export function history(messages: Message[]) {
  return messages
    .filter((m) => !m.failed && m.text)
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.text.slice(0, 2400) }));
}

/** what to ask on this page, before anything is asked */
export function suggestions(path: string, failed: string | null): string[] {
  if (failed) return ["Why did the deploy fail?", "Fix the failed deploy", "What does this page show?"];
  if (path.startsWith("/deploy") || path.startsWith("/core/deploy")) return ["Is TOSSI Core deployed and healthy?", "What did the last deploy do?", "What does this page show?"];
  if (path.startsWith("/ran")) return ["Is any RAN stack failing?", "Which gNBs are connected to the core?", "What does this page show?"];
  if (path.startsWith("/smo") || path.startsWith("/ric")) return ["Is it healthy?", "Is the SMO connected to the Near-RT RIC?", "What does this page show?"];
  if (path.startsWith("/agents") || path.startsWith("/alarms")) return ["What needs my attention?", "Explain the open incidents", "Are repairs waiting for me?"];
  return ["Is my network healthy?", "What needs my attention?", "What does this page show?"];
}
