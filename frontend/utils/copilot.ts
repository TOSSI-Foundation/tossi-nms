// The copilot ("TOSSI Copilot", on every page): what the page shows, sent with each question, and the calls to the NMS's
// /api/copilot (which relays to TOSSI Agents, where the copilot thinks and fixes). Operator 2026-12-06.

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
/** one message of the conversation; an assistant's carries what it read, fixed and proposes */
export type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  page?: string;
  turn?: string;
  view?: TurnView;
  failed?: { code?: string; error: string };
  decided?: Record<string, { ok: boolean; text: string } | "dismissed">;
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

export type StartAnswer = { ok: boolean; turn?: string; session?: string; view?: TurnView; code?: string; error?: string };
export const startTurn = (body: { message: string; history: { role: string; content: string }[]; page: PageContext; session: string; auto: boolean }) =>
  call<StartAnswer>("POST", "/api/copilot", body);
export const readTurn = (id: string) => call<TurnView & { ok: boolean; code?: string; error?: string }>("GET", `/api/copilot/turn/${id}`);
export const stopTurn = (id: string) => call<{ ok: boolean }>("POST", `/api/copilot/turn/${id}/stop`, {});
export const applyProposal = (session: string, p: Proposal) =>
  call<{ ok: boolean; done?: string; error?: string }>("POST", "/api/copilot/apply", { session, proposal: p.id, runner: p.runner, tool: p.tool, args: p.args }, 95000);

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

const KEY = "tossi-copilot";
export type Saved = { session: string; messages: Message[]; auto: boolean };

export function load(user: string): Saved {
  try {
    const v = JSON.parse(localStorage.getItem(`${KEY}:${user}`) || "null");
    if (v && typeof v.session === "string" && Array.isArray(v.messages)) return { auto: true, ...v };
  } catch {
    /* storage off or a bad value: a new conversation */
  }
  return { session: newSession(), messages: [], auto: true };
}

export function save(user: string, s: Saved) {
  try {
    localStorage.setItem(`${KEY}:${user}`, JSON.stringify({ ...s, messages: s.messages.slice(-60) }));
  } catch {
    /* a private window: the conversation is only not kept */
  }
}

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
