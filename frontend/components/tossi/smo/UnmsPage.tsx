"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PageHead } from "@/components/tossi/ui";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { SmoProblem, TargetPick } from "./common";
import { useSmoAdmin, useSmoRefresh, useTargets } from "@/utils/smo/api";
import { startJob, useIssues, useUJobs, useUStatus } from "./unmsApi";
import { pickJob, type UStatus } from "./unmsLogic";
import { DeployForm, ManageCard, StatusCard, type Act } from "./UnmsParts";
import { AifCard } from "./UnmsAif";
import { ActivityCard, LogsCard } from "./UnmsActivity";
import { IssueChip, IssuesDialog } from "./UnmsIssues";

const SUB = "Install, restart and fix UNMS, the SMO operations portal, and AIF, the gateway that signs its agents' tool calls.";

function Body({ st, act }: { st: UStatus; act: Act }) {
  return (
    <>
      <StatusCard st={st} />
      {st.installed ? <ManageCard st={st} act={act} /> : <DeployForm st={st} act={act} />}
      {(st.aif_info.installed || st.outside.aif) && <AifCard st={st} act={act} />}
    </>
  );
}

export function UnmsPage() {
  const t = useTargets();
  const target = t.data?.selected ?? "";
  const jobsQ = useUJobs();
  const jobs = jobsQ.data ?? [];
  const running = jobs.find((j) => j.state === "running");
  const q = useUStatus(target, running ? 2000 : 5000);
  const issuesQ = useIssues(!running);
  const { admin, why } = useSmoAdmin();
  const refresh = useSmoRefresh();
  const [picked, setPicked] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !running) refresh();
    was.current = !!running;
  }, [running]);
  const gate = { off: !admin || !!running, why: !admin ? why : running ? `A ${running.action} job is running` : "" };
  const run = async (path: string, body: unknown) => { setPicked((await startJob(path, body)).id); refresh(); };
  const act: Act = { gate, run };
  const issues = issuesQ.data?.issues ?? [];
  const onClose = useCallback(() => setOpen(false), []);
  if (q.error && !q.data) return <SmoProblem error={q.error} what="UNMS" />;
  const id = pickJob(jobs, picked);
  return (
    <>
      <PageHead title="UNMS" sub={SUB} actions={<TargetPick disabled={!!running} />} />
      <div className="t-row" style={{ gap: 10, flexWrap: "wrap" }}>
        <IssueChip n={issues.length} onClick={() => setOpen(true)} />
      </div>
      {open && <IssuesDialog issues={issues} act={act} onClose={onClose} onFix={async (fid) => { await run("/unms/fix", { id: fid }); setOpen(false); }} />}
      <ErrLine text={t.error?.message ?? ""} />
      {q.data ? <Body st={q.data} act={act} /> : <span className="t-faint">Reading UNMS…</span>}
      <ActivityCard id={id} jobs={jobs} onPick={setPicked} issues={issues.length} />
      {q.data && <LogsCard st={q.data} />}
    </>
  );
}
