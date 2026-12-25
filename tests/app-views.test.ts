import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("every view gets what the tool call asked for, so it doesn't show today instead", () => {
  const app = readFileSync(new URL("../src/app.tsx", import.meta.url), "utf-8");
  const views = [.../VALID_VIEWS = new Set\(\[([^\]]+)\]/.exec(app)![1]!.matchAll(/"([\w-]+)"/g)];
  const rendered = [...app.matchAll(/visibleCharts\?\.has\("([\w-]+)"\) && \(?\s*<\w+([^>]*)\/>/g)];
  expect(rendered.map((r) => r[1]).toSorted()).toEqual(views.map((v) => v[1]).toSorted());
  expect(rendered.filter((r) => !r[2]!.includes("args={toolArgs}")).map((r) => r[1])).toEqual([]);
});
