// SPDX-FileCopyrightText: 2026 TOSSI Foundation
// SPDX-License-Identifier: Apache-2.0

import { renderToStaticMarkup } from "react-dom/server";
import { md } from "./RanDeployAgent";

// the agent's answer from the operator's screenshot (2026-11-27): a list, a lone-backtick fence, inline code
const ANSWER = [
  "The file wasn't updated — my earlier attempt via `save_settings` didn't work because `SITE_VALUES` is a file path.",
  "",
  "The DU config file `examples/liteon/du.yaml` still has old CPU pins. You must edit that file on the node:",
  "",
  "- Line in `du-config.yml`:",
  "- `hal: → eal_args: --lcores (16-17)@(16,18)` (change `(0-1)@(0,2,4)`)",
  "",
  "After editing, re-run:",
  "",
  "`",
  "deploy split72-fapi",
  "`",
].join("\n");

describe("the RAN agent's answers are rendered as markdown", () => {
  const html = renderToStaticMarkup(<div>{md(ANSWER)}</div>);
  it("makes paragraphs, a list and a code block, and leaves no stray backtick", () => {
    expect((html.match(/<p>/g) ?? []).length).toBe(3);
    expect(html).toContain("<ul><li>Line in <code>du-config.yml</code>:</li>");
    expect(html).toContain('<pre class="t-ran-agent__code">deploy split72-fapi</pre>');
    expect(html.replace(/<code>[^<]*<\/code>/g, "")).not.toMatch(/`/);
  });
  it("keeps a numbered list numbered and a ``` block whole", () => {
    const h = renderToStaticMarkup(<div>{md("1. one\n2. two\n```yaml\na: 1\nb: 2\n```")}</div>);
    expect(h).toContain("<ol><li>one</li><li>two</li></ol>");
    expect(h).toContain('<pre class="t-ran-agent__code">a: 1\nb: 2</pre>');
  });
  if (process.env.SHOT_OUT) require("fs").writeFileSync(process.env.SHOT_OUT, html);
});
