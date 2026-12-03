// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import type { ReactNode } from "react";
import { ConBars, Console, type ConCounter } from "@/components/tossi/console/Console";

// The Overview's mission control: the network's state in one line, the numbers an operator watches, and the last 24
// hours of alarms (every source, raised and cleared) and of the agents' incidents, on the shared page console. Every
// number comes from data the page already reads.

export type McCounter = ConCounter;
/** incidents opened and resolved (fixed by the agents or cleared with no fix) per hour */
export type McHours = { opened: number[]; resolved: number[] } | null;
export type McAlarms = { raised: number[]; cleared: number[] } | null;

export function MissionControl({ status, freshness, counters, hours, alarms }: { status: ReactNode; freshness: ReactNode; counters: McCounter[]; hours: McHours; alarms: McAlarms }) {
  return (
    <Console label="Network at a glance" title={status} side={freshness} counters={counters} className="t-ov-mc">
      {alarms && <ConBars title="Alarms, every source" a={alarms.raised} aName="raised" b={alarms.cleared} bName="cleared" />}
      {hours && <ConBars title="Incidents" a={hours.opened} aName="opened" b={hours.resolved} bName="resolved" />}
    </Console>
  );
}
