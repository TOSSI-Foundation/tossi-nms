"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// /ml on its own opens the first page of ML Training (a client redirect: the NMS is a static export)
export default function MlIndexPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/ml/runs");
  }, [router]);
  return null;
}
