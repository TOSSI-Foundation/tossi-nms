// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

// Q104 (operator 2026-11-29): each product's Deploy under its own sidebar header. The deploy page is one page with a tab
// per product; TOSSI CORE › Deploy and TOSSI RAN › Deploy show it with only their own part ("main" = the core form,
// "ran" = the RAN stacks, ISAC and dApps). "" = every tab (the Deploy page).
import { createContext } from "react";

export const DeployOnly = createContext<"" | "main" | "ran">("");
