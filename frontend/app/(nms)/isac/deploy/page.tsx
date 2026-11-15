import { redirect } from "next/navigation";

// ISAC deploy is the ISAC tab of Deploy now; old links land there
export default function IsacDeploy() {
  redirect("/deploy?view=isac");
}
