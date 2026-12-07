// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

"use client";

import { useEffect, useState } from "react";
import { Card, CardHead, Empty, PageHead, Seg } from "@/components/tossi/ui";
import { GLOSSARY, GLOSSARY_AREAS, type GlossaryArea } from "@/components/tossi/glossary";

// Glossary: every term the NMS uses, in plain words, by area. The same text shows on hover wherever a term has a
// dotted underline (Term in components/tossi/ui.tsx), so a word read on any page can be looked up here too.

type AreaF = "all" | GlossaryArea;
const ENTRIES = Object.entries(GLOSSARY).sort(([a], [b]) => a.localeCompare(b, "en", { sensitivity: "base" }));
// a term's anchor, the one Find links to (components/tossi/Search.tsx): "PDU session" is #term-PDU-session
const anchor = (k: string) => `term-${k.replace(/[^A-Za-z0-9]+/g, "-")}`;

export default function GlossaryPage() {
  const [text, setText] = useState("");
  const [area, setArea] = useState<AreaF>("all");
  // the term a link asked for (#term-…): the search and area are cleared so it shows, and it is marked
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const read = () => {
      let id = "";
      try {
        id = decodeURIComponent(window.location.hash.slice(1));
      } catch {
        return;
      }
      if (!id.startsWith("term-")) return;
      setText("");
      setArea("all");
      setAsked(id);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  useEffect(() => {
    if (asked) document.getElementById(asked)?.scrollIntoView({ block: "start" });
  }, [asked]);
  const words = text.trim().toLowerCase();
  const found = ENTRIES.filter(([k, g]) => !words || `${k} ${g.name ?? ""} ${g.text}`.toLowerCase().includes(words));
  const inArea = (a: AreaF) => found.filter(([, g]) => a === "all" || g.area === a);
  const areas = GLOSSARY_AREAS.filter((a) => (area === "all" || area === a) && inArea(a).length > 0);
  return (
    <>
      <PageHead title="Glossary" sub="Definitions of terms used in this NMS." />
      <div className="t-gloss-tools">
        <input className="t-input" type="search" placeholder="Find a term, for example PCI or slice" aria-label="Find a term" value={text} onChange={(e) => setText(e.target.value)} />
        <Seg<AreaF>
          options={[{ value: "all", label: "Every area" }, ...GLOSSARY_AREAS.map((a) => ({ value: a, label: a }))]}
          value={area}
          onChange={setArea}
          counts={Object.fromEntries((["all", ...GLOSSARY_AREAS] as AreaF[]).map((a) => [a, inArea(a).length]))}
        />
      </div>
      {areas.length === 0 ? (
        <Card>
          <Empty icon="search" title="No term matches">
            Try a shorter word, or clear the search.
          </Empty>
        </Card>
      ) : (
        areas.map((a) => (
          <Card key={a}>
            <CardHead title={a} meta={`${inArea(a).length} ${inArea(a).length === 1 ? "term" : "terms"}`} />
            <dl className="t-gloss">
              {inArea(a).map(([k, g]) => (
                <div key={k} id={anchor(k)} className={anchor(k) === asked ? "is-asked" : undefined}>
                  <dt>
                    <b>{k}</b>
                    {g.name && <span>{g.name}</span>}
                  </dt>
                  <dd>{g.text}</dd>
                </div>
              ))}
            </dl>
          </Card>
        ))
      )}
    </>
  );
}
