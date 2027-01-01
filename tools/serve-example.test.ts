import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { createExampleServer } from "./serve-example.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

interface ResponseResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function sendRawRequest(port: number, reqPath: string, method = "GET"): Promise<ResponseResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("serve-example", () => {
  let activeServer: ReturnType<typeof createExampleServer> | null = null;

  afterEach(async () => {
    if (activeServer) {
      await new Promise<void>((resolve, reject) => {
        activeServer?.close((err) => (err ? reject(err) : resolve()));
      });
      activeServer = null;
    }
  });

  async function startServer(): Promise<number> {
    activeServer = createExampleServer(root);
    await new Promise<void>((resolve) => {
      activeServer?.listen(0, "127.0.0.1", resolve);
    });
    const address = activeServer.address() as AddressInfo;
    return address.port;
  }

  it("serves /example/ with 200 HTML referencing ../tokens.css", async () => {
    const port = await startServer();
    const res = await sendRawRequest(port, "/example/");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.body).toContain("../tokens.css");
  });

  it("serves /tokens.css, /design-system.css, and /example/dashboard.html with 200", async () => {
    const port = await startServer();

    const tokens = await sendRawRequest(port, "/tokens.css");
    expect(tokens.status).toBe(200);
    expect(tokens.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(tokens.headers["x-content-type-options"]).toBe("nosniff");
    expect(tokens.body).toContain(":root");

    const ds = await sendRawRequest(port, "/design-system.css");
    expect(ds.status).toBe(200);
    expect(ds.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(ds.body).toContain(".ds-panel");

    const dashboard = await sendRawRequest(port, "/example/dashboard.html");
    expect(dashboard.status).toBe(200);
    expect(dashboard.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(dashboard.body).toContain("../design-system.css");

    const components = await sendRawRequest(port, "/design-system/components.html");
    expect(components.status).toBe(200);
    expect(components.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(components.body).toContain("Base components");

    const layout = await sendRawRequest(port, "/design-system/layouts/sidebar-workspace.html");
    expect(layout.status).toBe(200);
    expect(layout.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(layout.body).toContain("Sidebar workspace");
  });

  it("rejects non-allowlisted repo files and path traversal", async () => {
    const port = await startServer();

    const pkg = await sendRawRequest(port, "/package.json");
    expect([403, 404]).toContain(pkg.status);

    const traversal = await sendRawRequest(port, "/../etc/passwd");
    expect([403, 404]).toContain(traversal.status);

    const encodedTraversal = await sendRawRequest(port, "/example/%2e%2e/package.json");
    expect([403, 404]).toContain(encodedTraversal.status);
  });

  it("rejects non-GET/HEAD requests with 405", async () => {
    const port = await startServer();
    const res = await sendRawRequest(port, "/example/", "POST");

    expect(res.status).toBe(405);
  });
});
