"use client";

import React, { useState, useEffect } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { nmsApi } from "./nmsApi";

const DynamicReactSwagger = dynamic(() => import("./react-swagger"), {
  ssr: false,
  loading: () => <p>Loading the API viewer…</p>,
});

type Spec = Record<string, unknown>;

// Without the NMS's own description (the NMS backend serves it at /swagger/doc.json) the page still lists the TOSSI
// Agents and Deploy calls, which nmsApi adds.
const BARE: Spec = { swagger: "2.0", info: { title: "TOSSI NMS API", version: "" }, paths: {} };

export default function IndexPage() {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [missing, setMissing] = useState("");

  useEffect(() => {
    let live = true;
    async function fetchSpecs() {
      let doc = BARE;
      let why = "";
      try {
        const response = await fetch("/swagger/doc.json");
        if (!response.ok) why = `the NMS answered HTTP ${response.status}`;
        else {
          try {
            const j = await response.json();
            // a backend without the description can answer 200 with something else ({} from the sample backend)
            if (j && typeof j === "object" && (j.swagger || j.openapi) && j.paths) doc = j;
            else why = "its answer is not an API description";
          } catch {
            why = "its answer is not JSON";
          }
        }
      } catch {
        why = "the NMS is not answering";
      }
      if (!live) return;
      setMissing(why);
      setSpec(nmsApi(doc));
    }

    fetchSpecs();
    return () => {
      live = false;
    };
  }, []);

  return (
    <section className="container">
      <p>
        <Link href="/overview">← Back to TOSSI NMS</Link>
      </p>
      <h1>TOSSI NMS API</h1>
      <p>
        The calls this NMS makes: sign-in, accounts, subscribers, device groups and network slices on the NMS backend, and the
        TOSSI Agents and deploy agent calls it passes on. TOSSI RAN&apos;s calls (/api/ran/…, passed on to the RAN backend) are
        not listed here.
      </p>
      <p>
        <strong>Calls act on the network this NMS manages.</strong> Try it out sends a real request to this NMS: a POST can deploy
        or destroy a core, add a server or run an agent&apos;s change. To call the API, sign in with POST /login to get a token,
        press Authorize and enter <code>Bearer</code> followed by the token.
      </p>
      {missing && (
        <p role="status">
          The NMS&apos;s own API description (swagger/doc.json) could not be read: {missing}. Only the TOSSI Agents and Deploy
          calls are listed below; sign-in, accounts, subscribers, device groups and network slices are missing.
        </p>
      )}
      {spec ? <DynamicReactSwagger spec={spec} /> : <p>Reading the API description…</p>}
    </section>
  );
}
