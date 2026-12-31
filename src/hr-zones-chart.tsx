import { useState, useEffect, useCallback } from "react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Cell } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart.tsx";
import type { ChartConfig } from "@/components/ui/chart.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import type { ToolArgs } from "@/lib/tool-args.ts";
import { resolveActivity } from "@/lib/activity.ts";
import { hrZonesChartModel, type HrZonePoint } from "@/lib/chart-data.ts";

interface HrZonesResult {
  zones?: Array<{ zoneNumber: number; secsInZone: number; zoneLowBoundary: number }>;
  totalSecondsInZones?: number | null;
  activityDurationSeconds?: number | null;
  belowZone1Seconds?: number | null;
  zonedSecondsExceedDurationSeconds?: number;
  unavailableReason?: string;
  note?: string;
}

const ZONE_COLORS = [
  "var(--chart-2)", // Zone 1 — teal/green
  "var(--chart-1)", // Zone 2 — orange/blue
  "var(--chart-3)", // Zone 3 — blue
  "var(--chart-4)", // Zone 4 — purple
  "var(--chart-5)", // Zone 5 — red-orange
];

const chartConfig = {
  minutes: { label: "Time", color: "var(--chart-1)" },
} satisfies ChartConfig;

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "0:00";
  const totalSecs = Math.round(seconds);
  const h = Math.floor(totalSecs / 3600);
  const m = Math.floor((totalSecs % 3600) / 60);
  const s = totalSecs % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

function CustomTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload: HrZonePoint }>;
}) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;

  return (
    <div className="min-w-[160px] rounded-lg border border-border/50 bg-background px-2 py-1.5 text-[10px] leading-tight shadow-xl">
      <div className="font-medium text-[11px]">
        {p.zoneNumber === 0 ? "Below Zone 1" : `Zone ${p.zoneNumber}`}
      </div>
      {p.zoneNumber > 0 && <div className="text-muted-foreground">{p.zoneLowBoundary}+ bpm</div>}

      <div className="mt-1 grid gap-px">
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <span
              className="inline-block h-2 w-2 shrink-0 rounded-[2px]"
              style={{
                backgroundColor:
                  p.zoneNumber === 0
                    ? "var(--muted-foreground)"
                    : (ZONE_COLORS[p.zoneNumber - 1] ?? ZONE_COLORS[0]),
              }}
            />
            Time
          </span>
          <span className="font-mono font-medium tabular-nums">{formatDuration(p.seconds)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground">% of {p.percentageBasis}</span>
          <span className="font-mono font-medium tabular-nums">{p.percentage.toFixed(1)}%</span>
        </div>
      </div>
    </div>
  );
}

export function HrZonesChart({
  callTool,
  args,
}: {
  /** What the tool call asked for (date / activity); defaults to today/latest */
  args?: ToolArgs;
  callTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<Record<string, unknown> | null>;
}) {
  const [data, setData] = useState<HrZonePoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activityName, setActivityName] = useState<string | null>(null);
  const [totalSeconds, setTotalSeconds] = useState(0);
  const [totalLabel, setTotalLabel] = useState("Total");
  const [warning, setWarning] = useState<string | null>(null);

  const fetchHrZones = useCallback(async () => {
    setLoading(true);
    setError(null);
    setWarning(null);
    setTotalSeconds(0);
    setData([]);
    try {
      // The requested activity, else the most recent
      const activity = await resolveActivity(callTool, args);
      if (!activity) {
        setError("No activities found");
        return;
      }
      const activityId = activity.id;
      setActivityName([activity.name ?? "Activity", activity.date].filter(Boolean).join(" · "));

      // Fetch HR zones for that activity
      const zonesResult = (await callTool("get-activity-hr-zones", {
        activityId,
      })) as HrZonesResult | null;
      // Percentages are of the whole activity only when its duration is
      // known; otherwise the model labels them as of zoned time and
      // warns, instead of presenting the zoned total as the total
      const model = hrZonesChartModel(zonesResult);
      if (model.unavailable) {
        setError(model.unavailable);
        return;
      }
      setTotalSeconds(model.totalSeconds);
      setTotalLabel(model.totalLabel);
      setWarning(model.warning);
      setData(model.points);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load HR zone data");
    } finally {
      setLoading(false);
    }
  }, [callTool, args]);

  useEffect(() => {
    fetchHrZones();
  }, [fetchHrZones]);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between pb-2">
        <CardTitle className="text-sm">
          HR Zones{activityName ? ` — ${activityName}` : ""}
        </CardTitle>
        {totalSeconds > 0 && (
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span>
              {totalLabel}: {formatDuration(totalSeconds)}
            </span>
          </div>
        )}
        {warning && <div className="text-[11px] text-destructive">{warning}</div>}
      </CardHeader>
      <CardContent>
        {loading && (
          <div className="flex items-center justify-center h-48 text-sm text-muted-foreground">
            Loading HR zone data...
          </div>
        )}

        {error && (
          <div className="flex items-center justify-center h-48 text-sm text-destructive">
            {error}
          </div>
        )}

        {!loading && !error && data.length === 0 && (
          <div className="flex items-center justify-center h-48 text-sm text-muted-foreground">
            No HR zone data available
          </div>
        )}

        {!loading && !error && data.length > 0 && (
          <ChartContainer config={chartConfig} className="aspect-auto h-[220px] w-full">
            <BarChart
              data={data}
              layout="vertical"
              margin={{ top: 4, right: 48, bottom: 0, left: 0 }}
              barCategoryGap="20%"
            >
              <CartesianGrid horizontal={false} />
              <YAxis
                dataKey="zone"
                type="category"
                tickLine={false}
                axisLine={false}
                tickMargin={4}
                width={140}
                tick={{ fontSize: 11 }}
              />
              <XAxis
                type="number"
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => `${Math.round(v)}m`}
              />
              <ChartTooltip cursor={false} content={<CustomTooltip />} />
              <Bar
                dataKey="minutes"
                radius={[0, 4, 4, 0]}
                fillOpacity={0.7}
                isAnimationActive={false}
                label={{
                  position: "right" as const,
                  fontSize: 11,
                  fill: "var(--foreground)",
                  formatter: (value) => {
                    const mins = Number(value ?? 0);
                    const totalSecs = Math.round(mins * 60);
                    const m = Math.floor(totalSecs / 60);
                    const s = totalSecs % 60;
                    return `${m}:${s.toString().padStart(2, "0")}`;
                  },
                }}
              >
                {data.map((entry) => (
                  <Cell
                    key={entry.zoneNumber}
                    fill={
                      entry.zoneNumber === 0
                        ? "var(--muted-foreground)"
                        : (ZONE_COLORS[entry.zoneNumber - 1] ?? ZONE_COLORS[0])
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
