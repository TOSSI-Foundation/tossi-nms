"use client";

import { useNamespaces, useServices } from "@/utils/cluster/hooks";
import { dashboardLinks } from "@/utils/cluster/model";

export function Dashboards() {
  const services = useServices(["nonrtric", "onap"]);
  const unms = !!useNamespaces().data?.names.includes("tossi-unms");
  const host = typeof window === "undefined" ? "" : window.location.hostname;
  const links = dashboardLinks(services, host, unms);
  if (!links.length) return null;
  return (
    <div className="t-row" style={{ gap: 16, flexWrap: "wrap", padding: "0 16px 16px" }}>
      <span className="t-faint">Dashboards</span>
      {links.map((l) => <a key={l.label} className="t-link" href={l.url} target="_blank" rel="noreferrer">{l.label}</a>)}
    </div>
  );
}
