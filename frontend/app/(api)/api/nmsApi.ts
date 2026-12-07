// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

// What the API page documents: the NMS API this TOSSI NMS really uses.
// The generated spec still carries the gNB and UPF inventory; the backend
// keeps them, but no page calls them now (gNB inventory lists the gNBs on
// N2, from TOSSI Agents), so they are not shown. Device groups and network
// slices are: Subscribers reads them and moves SIMs between groups. The
// TOSSI Agents calls (/api/agents/..., the NMS backend's agents proxy) and
// the deploy agent's (/api/deploy/..., as utils/deploy.ts makes them) are
// added here, since they are not in the generated spec. Keep both lists in
// step with the calls the pages make.

type Json = Record<string, any>;

const HIDDEN = ["/config/v1/inventory/"];

const sec = [{ BearerAuth: [] }];
const ok = (what: string) => ({
  200: { description: what },
  401: { description: "Not signed in to the NMS" },
  503: { description: "This NMS is not connected to TOSSI Agents" },
});
const read = (summary: string, description: string) => ({ get: { tags: ["TOSSI Agents"], summary, description, security: sec, produces: ["application/json"], responses: ok("OK") } });
const body = (schema: Json) => [{ in: "body", name: "body", required: true, schema }];
const ADMIN = "Admins only. Needs the agents operator token on this NMS (TOSSI_AGENTS_TOKEN).";
const AGENTS = "/api/agents/api/v1/agents";
const DEPLOY = "/api/deploy";
const path = (name: string, example: string) => ({ in: "path", name, required: true, type: "string", "x-example": example });
const target = { in: "query", name: "target", required: true, type: "string", description: "The server, as /api/deploy/targets names it", "x-example": "10-10-1-111" };
// the deploy agent answers through the NMS backend (TOSSI_DEPLOY_URL)
const deployOk = (what: string) => ({
  200: { description: what },
  401: { description: "Not signed in to the NMS" },
  503: { description: "This NMS is not connected to the deploy agent" },
});
const deployGet = (summary: string, description: string, params: Json[] = []) => ({
  get: { tags: ["Deploy"], summary, description, security: sec, produces: ["application/json"], parameters: params, responses: deployOk("OK") },
});
const deployPost = (summary: string, description: string, schema: Json, responses: Json = {}) => ({
  post: { tags: ["Deploy"], summary, description, security: sec, consumes: ["application/json"], produces: ["application/json"], parameters: body(schema), responses: { ...deployOk("The agent's answer"), ...responses } },
});
const agentsPostOp = (summary: string, description: string, schema: Json, params: Json[] = []) => ({
  post: {
    tags: ["TOSSI Agents"],
    summary,
    description,
    security: sec,
    consumes: ["application/json"],
    produces: ["application/json"],
    parameters: [...params, ...body(schema)],
    responses: { ...ok("The agents' answer"), 403: { description: "Not an admin, or an action the agents refuse" } },
  },
});
// the deploy agent's answers, as toAnswers() in utils/deploy.ts builds them from the Deploy page's form
const answers = {
  type: "object",
  properties: {
    plmn: { type: "string", example: "00101" },
    tac: { type: "integer", example: 1 },
    upf_type: { type: "string", enum: ["bess", "eupf"] },
    upf_mode: { type: "string", enum: ["af_packet", "af_xdp", "dpdk", "cndp"] },
    ran: { type: "string", enum: ["no", "yes"] },
    core_gateway: { type: "string", example: "" },
    dnn: { type: "string", example: "internet" },
    ue_pool: { type: "string", example: "10.45.0.0/16" },
    five_qi: { type: "integer", example: 9 },
    arp: { type: "integer", example: 6 },
    ambr_dl_mbps: { type: "integer", example: 1000 },
    ambr_ul_mbps: { type: "integer", example: 200 },
    dnns: {
      type: "array",
      description: "Every data network chosen, the first one as above. A deploy agent that sets up one data network takes the first.",
      items: {
        type: "object",
        properties: {
          dnn: { type: "string", example: "internet" },
          ue_pool: { type: "string", example: "10.45.0.0/16" },
          five_qi: { type: "integer", example: 9 },
          arp: { type: "integer", example: 6 },
          ambr_dl_mbps: { type: "integer", example: 1000 },
          ambr_ul_mbps: { type: "integer", example: 200 },
        },
      },
    },
    subscribers: {
      type: "object",
      properties: {
        blocks: { type: "array", items: { type: "object", properties: { first_imsi: { type: "string", example: "001010000000101" }, count: { type: "integer", example: 3 }, key: { type: "string" }, opc: { type: "string" } } } },
        custom: { type: "array", items: { type: "object", properties: { imsi: { type: "string" }, key: { type: "string" }, opc: { type: "string" } } } },
        preset: { type: "string", description: "Not used: the NMS sends null and its test SIMs as blocks" },
      },
    },
  },
};

const ADDED: Json = {
  [`${AGENTS}/status`]: read("What the agents are doing", "Recent agent activity and the approvals waiting for an admin."),
  [`${AGENTS}/problems`]: read("Incidents", "Every problem the agents found: where, which agent, status, the steps from detected to learned, the timeline and references."),
  [`${AGENTS}/kpis`]: read("Live readings", "Each agent's live readings and checks, with value, healthy and detail."),
  [`${AGENTS}/changes`]: read("Change journal", "Every change an agent made, newest last."),
  [`${AGENTS}/change-records`]: read("Change plans", "Changes asked for through intents: the plan, its state and the result."),
  [`${AGENTS}/facts`]: read("What the agents checked", "The facts each agent collected, such as server reachability over SSH, network port links and links between servers."),
  [`${AGENTS}/servers`]: {
    ...read("Servers", "The TOSSI Agents host, every managed server with its stacks and health, and the machines found on the LAN. Needs the agents operator token on this NMS."),
    post: {
      tags: ["TOSSI Agents"],
      summary: "Add or connect a server, choose its stacks, scan the LAN",
      description: `op add: add a server by \`address\` and SSH \`user\`. With \`password\`, TOSSI Agents use it once to put their own key on the server and do not keep it; without it, their key line (\`key_line\` in the servers listing) must already be in that user's ~/.ssh/authorized_keys. op connect: connect a server added before (\`name\`) with its SSH \`password\`, used once the same way. op rediscover: look again at what runs on a server, and connect it once TOSSI's key is in. op stacks: the stacks the agents watch on a server (\`name\`, or \`self: true\` for the host). op scan: look for servers on the host's LAN. ${ADMIN}`,
      security: sec,
      consumes: ["application/json"],
      produces: ["application/json"],
      parameters: body({
        type: "object",
        properties: {
          op: { type: "string", enum: ["add", "connect", "rediscover", "stacks", "scan"] },
          address: { type: "string", example: "10.10.1.114" },
          user: { type: "string", example: "ubuntu" },
          password: { type: "string", format: "password" },
          name: { type: "string", example: "10-10-1-113" },
          self: { type: "boolean" },
          stacks: { type: "array", items: { type: "string" }, example: ["tossicore"] },
        },
      }),
      responses: { ...ok("Done; `note` says what happens next"), 403: { description: "Not an admin, or an operation the NMS does not allow" } },
    },
  },
  [`${AGENTS}/fleet`]: read("Agent monitoring assignments", "For each server and stack, whether the agents look after it now, and why not if they do not. Needs the agents operator token on this NMS."),
  [`${AGENTS}/models`]: {
    ...read("The AI model", "The model the agents reason with (the main one and, if set, the root cause model): provider, model and whether its key is set; never the key."),
    ...agentsPostOp("Test or save the AI model", `op test: try the settings without saving them. op save: the agents use them from now on. ${ADMIN}`, { type: "object", properties: { op: { type: "string", enum: ["test", "save"] }, main: { type: "object" }, rca: { type: "object" } } }),
  },
  [`${AGENTS}/ran-layers`]: {
    ...read("The RAN layers agent", "Each RAN stack's layers (PHY, MAC, RLC, PDCP, RRC, slice, RU) with their recommendations, every change it made and how it turned out, the layers that need approval after a rollback, and its brakes (control: killed, autonomy)."),
    ...agentsPostOp("Set the RAN layers agent's brakes", `op kill with on: stop (true) or release (false) every change it makes on its own; a kill drops its autonomy to observe, turns link adaptation off, deactivates every active dApp and declines its waiting requests. op autonomy with level: observe, recommend or act. ${ADMIN}`, { type: "object", properties: { op: { type: "string", enum: ["kill", "autonomy"] }, on: { type: "boolean" }, level: { type: "string", enum: ["observe", "recommend", "act"] } } }),
  },
  [`${AGENTS}/intents`]: read("Intents", "The goals given to the agents in plain words, newest first, with how far each got."),
  [`${AGENTS}/intent-reading/{id}`]: {
    get: { ...read("How the agents read an intent", "What the agents made of an intent sent with POST intent (its reading_id): the questions they ask before acting, the change they plan, and how far it got.").get, parameters: [path("id", "READING-ID")] },
  },
  [`${AGENTS}/intent/{id}`]: {
    get: { ...read("One intent's run", "The run an intent started (its reading's execution_id): each step from planned to applied and checked, and how it ended.").get, parameters: [path("id", "EXECUTION-ID")] },
  },
  [`${AGENTS}/intent`]: agentsPostOp(
    "Give the agents a goal, answer them, or cancel",
    `intent: a goal in plain words; the agents turn it into checks and changes, and may change the network to meet it. reading_id with answers: answers to the questions they asked about it. reading_id with cancel: true: drop it. ${ADMIN}`,
    { type: "object", properties: { intent: { type: "string", example: "Keep DL BLER under 10 % on every cell" }, reading_id: { type: "string" }, answers: { type: "object" }, cancel: { type: "boolean" } } },
  ),
  [`${AGENTS}/change-records/{id}`]: { get: { ...read("One change plan", "A change the agents planned: its steps, its state, the questions it waits on and the result.").get, parameters: [path("id", "CP-1A182CF873504D9D185")] } },
  [`${AGENTS}/change-records/{id}/{op}`]: agentsPostOp(
    "Act on a planned change",
    `approve: run it on the network now. answer: answers to its questions (run: true runs it). resume: go on with a paused change. cancel: drop it, or stop a running one and roll it back. ${ADMIN}`,
    { type: "object", properties: { answers: { type: "object" }, run: { type: "boolean" } } },
    [path("id", "CP-1A182CF873504D9D185"), { ...path("op", "approve"), enum: ["approve", "answer", "resume", "cancel"] }],
  ),
  [`${AGENTS}/ml/runs`]: read("Training runs", "Each training run: its dataset, progress, metrics and the model version it made."),
  [`${AGENTS}/ml/datasets`]: read("Datasets", "The datasets models learn from: their fields, size, sample rows and where they came from."),
  [`${AGENTS}/ml/evaluations`]: read("Evaluations", "Each model's versions with their scores against the gates, and the decisions waiting for an admin."),
  [`${AGENTS}/ml/evaluations/{id}/{op}`]: agentsPostOp(
    "Promote or keep a model version",
    `promote: that version becomes the one the agents use (a rollback promotes an earlier version in place of the current one). keep: stay on the current version, declining the candidate. ${ADMIN}`,
    { type: "object", properties: { version: { type: "string" }, replaces: { type: "string" } } },
    [path("id", "rca"), { ...path("op", "promote"), enum: ["promote", "keep"] }],
  ),
  [`${DEPLOY}/questions`]: deployGet("Deploy questions and defaults", "The deploy agent's questions (PLMN, TAC, user plane, data network, QoS, subscribers), their defaults and the test SIM presets. The Deploy page takes its defaults and choices from them."),
  [`${DEPLOY}/targets`]: deployGet("Where TOSSI Core can go", "This server and every server TOSSI Agents reach: reachable or not, and what is deployed there (PLMN, slice, DNN, UE pool, subscribers, UPF; never a key)."),
  [`${DEPLOY}/status`]: deployGet("Deploy progress", "Whether TOSSI Core is deployed on the server, the progress lines of a deploy running there, each step's state and how the last deploy ended.", [target]),
  [`${DEPLOY}/workloads`]: deployGet("The core's network functions now", "Every pod of the core on that server: ready or not, restarts, since when, version.", [target]),
  [`${DEPLOY}/check`]: deployPost(
    "Check a deploy",
    "Checks the answers against the server and changes nothing: problems, a verdict per user-plane mode (ready, prepare, incompatible), the network plan, the steps and the server changes it needs. ok: false with reasons is an answer, not an error.",
    { type: "object", properties: { answers, target: { type: "string", example: "10-10-1-111" } } },
  ),
  [`${DEPLOY}/apply`]: deployPost(
    "Deploy TOSSI Core",
    "Starts a deploy and answers at once; follow it with the status call. prepare: true lets the agent make the server changes the check listed. On a server where TOSSI Core runs, the steps that run again can restart its network functions: connected UEs may drop. Admins only.",
    { type: "object", properties: { answers, prepare: { type: "boolean" }, target: { type: "string", example: "10-10-1-111" } } },
    { 409: { description: "A deploy is already running" } },
  ),
  [`${DEPLOY}/destroy`]: deployPost(
    "Destroy TOSSI Core on a server",
    'Without confirm: what would be removed; nothing changes. With confirm: "destroy": removes TOSSI Core from that server, and every UE on it loses service. Admins only.',
    { type: "object", properties: { target: { type: "string", example: "10-10-1-111" }, confirm: { type: "string", enum: ["", "destroy"] } } },
  ),
};

const TAGS = [
  { name: "Auth", description: "Sign in and check the NMS is up" },
  { name: "User Accounts", description: "NMS users and passwords" },
  { name: "Subscribers", description: "The SIMs allowed on the network" },
  { name: "Deploy", description: "The deploy agent, through the NMS: deploy TOSSI Core and follow it" },
  { name: "TOSSI Agents", description: "What the agents see and do, read through the NMS (needs the NMS connected to TOSSI Agents)" },
];

export function nmsApi(spec: Json): Json {
  const paths: Json = {};
  for (const [p, ops] of Object.entries<Json>(spec.paths || {})) {
    if (HIDDEN.some((h) => p.startsWith(h))) continue;
    paths[p] = ops;
  }
  const out: Json = {
    ...spec,
    info: {
      ...(spec.info || {}),
      title: "TOSSI NMS API",
      description:
        "Every call acts on this NMS and the network it manages: Try it out sends a real request. Sign in with POST /login to get a token, press Authorize and enter Bearer followed by the token. Calls marked admins only are refused for other accounts.",
    },
    paths: { ...paths, ...ADDED },
    tags: TAGS,
    // the calls above say BearerAuth; the generated spec may not define it
    securityDefinitions: {
      ...(spec.securityDefinitions || {}),
      BearerAuth: spec.securityDefinitions?.BearerAuth ?? { type: "apiKey", in: "header", name: "Authorization", description: "Bearer and the token POST /login returns" },
    },
  };
  // the generated spec names localhost:5000; without a host, "Try it out"
  // calls the NMS this page was opened from
  delete out.host;
  return out;
}
