import { Fragment, useState, useEffect, useRef, useCallback, useMemo } from "react";
import { type App, useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { StepsChart } from "./steps-chart.tsx";
import { ActivitiesChart } from "./activities-chart.tsx";
import { SleepChart } from "./sleep-chart.tsx";
import { HeartRateChart } from "./heart-rate-chart.tsx";
import { TrainingChart } from "./training-chart.tsx";
import { RacePredictionsChart } from "./race-predictions-chart.tsx";
import { HrZonesChart } from "./hr-zones-chart.tsx";
import { StressChart } from "./stress-chart.tsx";
import { SplitsChart } from "./splits-chart.tsx";
import { RunPlanner } from "./run-planner";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/input.tsx";
import { encryptPassword } from "@/lib/encrypt-password.ts";
import type { ToolArgs } from "@/lib/tool-args.ts";
import { AppActionsContext, assistantNameFor, type AppActions } from "@/lib/app-actions.tsx";
import { WorkoutsView } from "./workouts-view.tsx";
import { BriefingView } from "./briefing-view.tsx";
import { TrainingWeekView } from "./training-week-view.tsx";
import { DashboardView } from "./dashboard-view.tsx";
import { RunReplayView } from "./run-replay-view.tsx";
import "./app.css";

type AuthState = "checking" | "login" | "mfa" | "authenticated";

function LoginForm({
  onSubmit,
  loading,
  error,
}: {
  onSubmit: (email: string, password: string) => void;
  loading: boolean;
  error: string | null;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle>Sign in to Garmin Connect</CardTitle>
        <CardDescription>Enter your credentials to continue</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(email, password);
          }}
        >
          {error && <div className="text-sm text-center text-destructive">{error}</div>}
          <div className="grid gap-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoFocus
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <Button type="submit" disabled={loading} className="w-full">
            {loading ? "Signing in..." : "Sign in"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function MfaForm({
  onSubmit,
  loading,
  error,
}: {
  onSubmit: (code: string) => void;
  loading: boolean;
  error: string | null;
}) {
  const [code, setCode] = useState("");

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle>Enter verification code</CardTitle>
        <CardDescription>Check your email or authenticator app</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(code);
          }}
        >
          {error && <div className="text-sm text-center text-destructive">{error}</div>}
          <div className="grid gap-2">
            <Label htmlFor="mfa-code">Verification code</Label>
            <Input
              id="mfa-code"
              type="text"
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
            />
          </div>
          <Button type="submit" disabled={loading} className="w-full">
            {loading ? "Verifying..." : "Verify"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

// Views that can be shown — tools declare their view via structuredContent.view
const VALID_VIEWS = new Set([
  "run-planner",
  "steps",
  "activities",
  "sleep",
  "heart-rate",
  "training",
  "race-predictions",
  "hr-zones",
  "stress",
  "splits",
  "workouts",
  "briefing",
  "week",
  "dashboard",
  "replay",
]);

export function GarminApp() {
  const [authState, setAuthState] = useState<AuthState>("checking");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // null = unknown (waiting for ontoolresult to tell us which view)
  const [visibleCharts, setVisibleCharts] = useState<Set<string> | null>(null);
  // Arguments of the tool call that opened the app (date, activityId, ...)
  const [toolArgs, setToolArgs] = useState<ToolArgs | undefined>(undefined);
  // How many calls there have been: each one starts its view over
  const [toolCalls, setToolCalls] = useState(0);
  // Parsed result of that call, for views that render it directly (dashboard)
  const [toolData, setToolData] = useState<unknown>(undefined);
  const appRef = useRef<App | null>(null);

  const callTool = useCallback(async (name: string, args?: Record<string, unknown>) => {
    const app = appRef.current;
    if (!app) return null;
    const result = await app.callServerTool({ name, arguments: args });
    const text = result.content?.[0];
    const message = text && "text" in text ? text.text : undefined;
    // Error results carry a plain-text message, not JSON
    if (result.isError) {
      throw new Error(message || `${name} failed`);
    }
    return message ? (JSON.parse(message) as Record<string, unknown>) : null;
  }, []);

  const checkAuth = useCallback(async () => {
    const data = await callTool("garmin-check-auth");
    if (data?.authenticated) {
      setAuthState("authenticated");
    } else {
      setAuthState("login");
    }
  }, [callTool]);

  const handleLogin = useCallback(
    async (email: string, password: string) => {
      setLoading(true);
      setError(null);
      try {
        // Never send the plaintext password: the host may log tool arguments
        const keyData = await callTool("garmin-get-login-key");
        const encryptedPassword = await encryptPassword(password, String(keyData?.publicKey));
        const data = await callTool("garmin-login", { email, encryptedPassword });
        if (data?.status === "needs_mfa") {
          setAuthState("mfa");
        } else {
          setAuthState("authenticated");
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Login failed");
      } finally {
        setLoading(false);
      }
    },
    [callTool],
  );

  const handleMfa = useCallback(
    async (code: string) => {
      setLoading(true);
      setError(null);
      try {
        await callTool("garmin-submit-mfa", { code });
        setAuthState("authenticated");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Verification failed");
      } finally {
        setLoading(false);
      }
    },
    [callTool],
  );

  const handleLogout = useCallback(async () => {
    setLoading(true);
    try {
      await callTool("garmin-logout");
      setAuthState("login");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Logout failed");
    } finally {
      setLoading(false);
    }
  }, [callTool]);

  const {
    app,
    isConnected,
    error: connError,
  } = useApp({
    appInfo: { name: "garmin-mcp-app", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (app) => {
      appRef.current = app;

      // Dev UI: show all charts (no host tool calls to route).
      // Claude Desktop: stay null until ontoolresult sets the view.
      // With ?tool=..., wait for the simulated tool result instead (see dev.tsx).
      if (
        typeof __DEV_UI__ !== "undefined" &&
        __DEV_UI__ &&
        !new URLSearchParams(location.search).has("tool")
      ) {
        setVisibleCharts(
          new Set([
            "run-planner",
            "steps",
            "activities",
            "sleep",
            "heart-rate",
            "training",
            "race-predictions",
            "hr-zones",
            "stress",
            "splits",
            "workouts",
            "briefing",
            "week",
            "dashboard",
            "replay",
          ]),
        );
      }

      // Registered before connect(): the host sends the result once
      app.addEventListener("toolresult", (params) => {
        // Route to the chart named in structuredContent.view, showing what
        // the call asked for (structuredContent.args)
        const sc = params.structuredContent as Record<string, unknown> | undefined;
        const view = sc?.view;
        if (typeof view === "string" && VALID_VIEWS.has(view)) {
          setToolArgs((sc?.args as ToolArgs | undefined) ?? undefined);
          setToolCalls((n) => n + 1);
          const first = (params.content as Array<{ type: string; text?: string }> | undefined)?.[0];
          let parsed: unknown;
          try {
            parsed = !params.isError && first?.text ? JSON.parse(first.text) : undefined;
          } catch {
            parsed = undefined;
          }
          setToolData(parsed);
          setVisibleCharts(new Set([view]));
        }

        // Handle auth errors
        if (params.isError) {
          const text = (params.content as Array<Record<string, unknown>>)?.[0];
          if (text && "text" in text) {
            try {
              const data = JSON.parse(text.text as string);
              if (data.code === "not_authenticated") {
                setAuthState("login");
              }
            } catch {
              // ignore parse errors
            }
          }
        }
      });
    },
  });

  useHostStyles(app, app?.getHostContext());

  // Display mode (inline / fullscreen), for views that can use the whole window
  const [displayMode, setDisplayModeState] = useState<"inline" | "fullscreen" | "pip">("inline");
  const [availableModes, setAvailableModes] = useState<string[]>([]);
  useEffect(() => {
    if (!app || !isConnected) return;
    const sync = () => {
      const ctx = app.getHostContext();
      if (ctx?.displayMode) setDisplayModeState(ctx.displayMode);
      setAvailableModes(ctx?.availableDisplayModes ?? []);
    };
    sync();
    app.addEventListener("hostcontextchanged", sync);
    return () => app.removeEventListener("hostcontextchanged", sync);
  }, [app, isConnected]);

  // Ask Claude / share what's on screen, when the host supports it
  const caps = isConnected ? app?.getHostCapabilities() : undefined;
  const actions = useMemo<AppActions>(
    () => ({
      callTool,
      assistantName: assistantNameFor(isConnected ? app?.getHostVersion()?.name : undefined),
      canAsk: !!caps?.message,
      ask: async (text) => {
        await appRef.current?.sendMessage({ role: "user", content: [{ type: "text", text }] });
      },
      canShareContext: !!caps?.updateModelContext,
      shareContext: async (text, data) => {
        await appRef.current?.updateModelContext({
          content: [{ type: "text", text }],
          ...(data && { structuredContent: data }),
        });
      },
      displayMode,
      canFullscreen: availableModes.includes("fullscreen"),
      setDisplayMode: async (mode) => {
        const result = await appRef.current?.requestDisplayMode({ mode });
        if (result?.mode) setDisplayModeState(result.mode);
      },
    }),
    [callTool, caps, app, isConnected, displayMode, availableModes],
  );

  useEffect(() => {
    if (isConnected) {
      checkAuth();
    }
  }, [isConnected, checkAuth]);

  if (connError)
    return (
      <div className="flex items-center justify-center min-h-screen text-destructive">
        Error: {connError.message}
      </div>
    );
  if (!isConnected)
    return (
      <div className="flex items-center justify-center min-h-screen text-muted-foreground">
        Connecting...
      </div>
    );

  switch (authState) {
    case "checking":
      return (
        <div className="flex items-center justify-center min-h-screen text-muted-foreground">
          Checking authentication...
        </div>
      );
    case "login":
      return (
        <div className="flex items-center justify-center min-h-screen p-4">
          <LoginForm onSubmit={handleLogin} loading={loading} error={error} />
        </div>
      );
    case "mfa":
      return (
        <div className="flex items-center justify-center min-h-screen p-4">
          <MfaForm onSubmit={handleMfa} loading={loading} error={error} />
        </div>
      );
    case "authenticated":
      return (
        <AppActionsContext.Provider value={actions}>
          <div className="flex flex-col p-4 gap-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span
                  className="w-2 h-2 rounded-full"
                  style={{ backgroundColor: "var(--success)" }}
                />
                Connected to Garmin
              </div>
              <Button variant="outline" size="sm" onClick={handleLogout} disabled={loading}>
                {loading ? "Logging out..." : "Log out"}
              </Button>
            </div>
            {/* Nothing of the tool call before stays, also when both asked for the same */}
            <Fragment key={toolCalls}>
              {visibleCharts?.has("run-planner") && (
                <RunPlanner callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("steps") && <StepsChart callTool={callTool} args={toolArgs} />}
              {visibleCharts?.has("activities") && (
                <ActivitiesChart callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("heart-rate") && (
                <HeartRateChart callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("sleep") && <SleepChart callTool={callTool} args={toolArgs} />}
              {visibleCharts?.has("training") && (
                <TrainingChart callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("race-predictions") && (
                <RacePredictionsChart callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("hr-zones") && (
                <HrZonesChart callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("stress") && <StressChart callTool={callTool} args={toolArgs} />}
              {visibleCharts?.has("splits") && <SplitsChart callTool={callTool} args={toolArgs} />}
              {visibleCharts?.has("workouts") && (
                <WorkoutsView callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("briefing") && (
                <BriefingView callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("week") && (
                <TrainingWeekView callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("replay") && (
                <RunReplayView callTool={callTool} args={toolArgs} />
              )}
              {visibleCharts?.has("dashboard") && (
                <DashboardView callTool={callTool} args={toolArgs} data={toolData} />
              )}
            </Fragment>
          </div>
        </AppActionsContext.Provider>
      );
  }
}
