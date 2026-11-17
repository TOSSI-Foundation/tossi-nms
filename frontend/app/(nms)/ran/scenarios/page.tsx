import { redirect } from "next/navigation";

// Scenarios became Scenes (the scene library): an old link goes there
export default function Page() {
  redirect("/ran/scenes");
}
