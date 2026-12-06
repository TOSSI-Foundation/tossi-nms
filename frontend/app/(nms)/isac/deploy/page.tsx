// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { redirect } from "next/navigation";

// ISAC deploy is the ISAC tab of Deploy now; old links land there
export default function IsacDeploy() {
  redirect("/ran/deploy?view=isac");
}
