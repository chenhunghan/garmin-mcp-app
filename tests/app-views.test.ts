import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const app = readFileSync(new URL("../src/app.tsx", import.meta.url), "utf-8");

it("every view gets what the tool call asked for, so it doesn't show today instead", () => {
  const views = [.../VALID_VIEWS = new Set\(\[([^\]]+)\]/.exec(app)![1]!.matchAll(/"([\w-]+)"/g)];
  const rendered = [...app.matchAll(/visibleCharts\?\.has\("([\w-]+)"\) && \(?\s*<\w+([^>]*)\/>/g)];
  expect(rendered.map((r) => r[1]).toSorted()).toEqual(views.map((v) => v[1]).toSorted());
  expect(rendered.filter((r) => !r[2]!.includes("args={toolArgs}")).map((r) => r[1])).toEqual([]);
});

it("every view starts over for another tool call, so nothing of the one before stays", () => {
  const views = (code: string) => code.match(/visibleCharts\?\.has\(/g) ?? [];
  const keyed = /<Fragment key=\{JSON\.stringify\(toolArgs[^>]*>(.*?)<\/Fragment>/s.exec(app)?.[1];
  expect(views(app)).not.toEqual([]);
  expect(views(keyed ?? "")).toEqual(views(app));
});
