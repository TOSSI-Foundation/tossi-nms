// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { Card, CardHead, Pill } from "@/components/tossi/ui";
import { ConfirmAction } from "@/components/tossi/ran/Confirm";
import { ErrLine } from "@/components/tossi/ran/tabs/RanTab";
import { useAttempt, useChartmuseum, type CmStatus } from "./unmsApi";
import type { Act } from "./UnmsParts";

// ChartMuseum for rApp onboarding (operator 2026-12-12): UNMS uploads an rApp's Helm chart to it, the ACM Kubernetes
// participant installs from it. Its own card on the UNMS page: its state, what is missing, Install and Verify. The job
// log (Activity, below) is the report.
const PILL: Record<CmStatus["state"], { tone: "ok" | "warn" | "idle"; text: string }> = {
  ready: { tone: "ok", text: "running and allowed" },
  incomplete: { tone: "warn", text: "not ready for onboarding" },
  blocked: { tone: "idle", text: "cannot be installed here" },
};

const INSTALL_DETAIL =
  "Creates a 2 Gi volume, a Deployment (ghcr.io/helm/chartmuseum:v0.16.2) and a Service chartmuseum:8080 in namespace " +
  "nonrtric, adds one repo to the ACM Kubernetes participant's allowed list and restarts the participant, then runs the four " +
  "checks. Nothing else is installed or changed.";
const VERIFY_DETAIL =
  "Runs the four checks: PVC, pod and Service; health and index from inside the cluster; an upload test (twice, then " +
  "listed and deleted); the participant's entry. Nothing is changed.";

export function ChartmuseumCard({ act }: { act: Act }) {
  const q = useChartmuseum();
  const at = useAttempt();
  const s = q.data;
  const { gate } = act;
  return (
    <Card>
      <CardHead title="ChartMuseum" meta="rApp onboarding: the chart repository UNMS uploads to and the ACM Kubernetes participant installs from" />
      <div className="t-card__body t-stack" style={{ gap: 10 }}>
        {!s ? (
          <span className="t-faint">{q.isError ? `Not read: ${(q.error as Error).message}` : "Reading…"}</span>
        ) : (
          <>
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <Pill tone={PILL[s.state].tone} dot={false}>{PILL[s.state].text}</Pill>
              <span className="t-mono">{s.url}</span>
            </div>
            {s.blocked && <div className="t-unms-note" role="note">{s.blocked}</div>}
            {!!s.missing.length && (
              <ul className="t-faint" style={{ margin: 0, paddingLeft: 18 }}>
                {s.missing.map((m) => <li key={m}>{m}</li>)}
              </ul>
            )}
            {s.state === "ready" && (
              <span className="t-faint">
                The participant&apos;s allowed list was edited in its ConfigMap, not in the onap-policy Helm values: a helm upgrade of
                that release removes it (its permanent place: policy-clamp-ac-k8s-ppnt.repoList.helm.repos).
              </span>
            )}
            <div className="t-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-start" }}>
              <ErrLine text={at.err} />
              {s.state !== "ready" && (
                <ConfirmAction label="Install ChartMuseum" className="t-btn" danger={false}
                  disabled={gate.off || !s.can_install} title={(!s.can_install ? s.blocked : gate.why) || undefined}
                  question="Install ChartMuseum for rApp onboarding?" detail={INSTALL_DETAIL} yes="Yes, install"
                  onConfirm={() => at.go(() => act.run("/unms/chartmuseum/install", {}))} />
              )}
              <ConfirmAction label="Verify" className="t-btn" danger={false}
                disabled={gate.off || !s.can_verify} title={(!s.can_verify ? "ChartMuseum is not running here" : gate.why) || undefined}
                question="Verify ChartMuseum?" detail={VERIFY_DETAIL} yes="Yes, verify"
                onConfirm={() => at.go(() => act.run("/unms/chartmuseum/verify", {}))} />
            </div>
          </>
        )}
      </div>
    </Card>
  );
}
