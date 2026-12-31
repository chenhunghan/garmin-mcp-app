/**
 * The built command (dist/index.js) as an assistant starts it: its own process
 * over stdio, with an empty home folder. Its requests to Garmin and everywhere
 * else are answered by the test.
 */
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client, type ClientOptions } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

/** The Node.js to run it with, when that's not the one running the tests */
const NODE = process.env.TEST_NODE || process.execPath;
export const COMMAND = {
  command: NODE,
  args: [
    "--import",
    new URL("reroute-fetch.mjs", import.meta.url).href,
    resolve("dist/index.js"),
  ],
};

/** One computer: its home folder, and Garmin as it sees it. */
export class Computer {
  readonly home = mkdtempSync(join(tmpdir(), "garmin-home-"));
  readonly tokens = join(this.home, "tokens");
  private http: Server;
  private clients: Client[] = [];

  constructor(answer: (request: Request) => Promise<Response>) {
    this.http = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const answered = await answer(
        new Request(String(req.headers["x-test-url"]), {
          method: req.method,
          headers: Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]),
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        }),
      );
      res.writeHead(answered.status, Object.fromEntries(answered.headers));
      res.end(Buffer.from(await answered.arrayBuffer()));
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((done) => this.http.listen(0, "127.0.0.1", done));
    return this;
  }

  get env(): Record<string, string> {
    return {
      PATH: process.env.PATH!,
      // The Worker runs in UTC; pin the command to UTC too, or the
      // parity comparison differs by "today" for the hours each day
      // the developer's time zone is on another calendar day
      TZ: "UTC",
      HOME: this.home,
      USERPROFILE: this.home,
      GARMIN_TOKEN_PATH: this.tokens,
      GARMIN_MCP_APP_CACHE: join(this.home, "cache"),
      TEST_FETCH_TO: `http://127.0.0.1:${(this.http.address() as AddressInfo).port}/`,
    };
  }

  /** An assistant that starts its own process of the command. */
  async assistant(name = "test", options?: ClientOptions): Promise<Client> {
    const transport = new StdioClientTransport({ ...COMMAND, env: this.env, stderr: "ignore" });
    const client = new Client({ name, version: "0" }, options);
    await client.connect(transport);
    this.clients.push(client);
    return client;
  }

  async stop(): Promise<void> {
    await Promise.all(this.clients.map((client) => client.close()));
    await new Promise((done) => this.http.close(done));
  }
}
