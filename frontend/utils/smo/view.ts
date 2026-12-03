// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { dashboards, nodePorts, type PlatformView } from "@/utils/cluster/model";
import { useAgentOrCluster } from "@/utils/cluster/view";
import { useSmoStatus, useTargets } from "./api";
import type { Status } from "./model";

const LINK_NAMESPACES = ["nonrtric", "onap", "smo"];

export function smoClusterStatus(view: PlatformView, host: string, services: Parameters<typeof dashboards>[0]): Status {
  const links = dashboards(services, host).map((l) => ({ ...l, service: "", namespace: "" }));
  const taken = links.map((l) => l.url.match(/:(\d+)/)?.[1]);
  const other = nodePorts(services).filter((o) => !taken.includes(String(o.node_port))).sort((a, b) => `${a.namespace}/${a.service}`.localeCompare(`${b.namespace}/${b.service}`));
  return { target: "host", deployed: view.total > 0, since: view.health === "ok" ? view.since : undefined, namespaces: view.namespaces, components: view.components, links: links.length || other.length ? { node_ip: host, links, other } : undefined };
}

export function useSmoView() {
  const t = useTargets();
  const target = t.data?.selected;
  const host = typeof window === "undefined" ? "" : window.location.hostname;
  return { target, ...useAgentOrCluster(t, useSmoStatus(target), "smo", (v, services) => smoClusterStatus(v, host, services), LINK_NAMESPACES) };
}
