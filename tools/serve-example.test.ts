import type { OutgoingHttpHeaders } from "node:http";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  createExampleRequestHandler,
  type ExampleRequest,
  type ExampleResponse,
} from "./serve-example.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const handler = createExampleRequestHandler(root);

interface ResponseResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function sendInProcessRequest(reqPath: string, method = "GET"): ResponseResult {
  let status = 0;
  const headers: Record<string, string | string[] | undefined> = {};
  const chunks: Buffer[] = [];

  const req: ExampleRequest = { url: reqPath, method };
  const res: ExampleResponse = {
    writeHead(code: number, rawHeaders?: OutgoingHttpHeaders) {
      status = code;
      if (rawHeaders !== undefined) {
        for (const [key, value] of Object.entries(rawHeaders)) {
          if (value === undefined) continue;
          headers[key.toLowerCase()] = Array.isArray(value) ? value : String(value);
        }
      }
      return res;
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
      }
      return res;
    },
  };

  handler(req, res);

  return {
    status,
    headers,
    body: Buffer.concat(chunks).toString("utf8"),
  };
}

describe("serve-example", () => {
  it("serves /example/ with 200 HTML referencing ../design-system/tokens.css", () => {
    const res = sendInProcessRequest("/example/");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.body).toContain("../design-system/tokens.css");
  });

  it("serves /design-system/tokens.css, /design-system/design-system.css, and /example/dashboard.html with 200", () => {
    const tokens = sendInProcessRequest("/design-system/tokens.css");
    expect(tokens.status).toBe(200);
    expect(tokens.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(tokens.headers["x-content-type-options"]).toBe("nosniff");
    expect(tokens.body).toContain(":root");

    const ds = sendInProcessRequest("/design-system/design-system.css");
    expect(ds.status).toBe(200);
    expect(ds.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(ds.body).toContain('@import "./components/button/component.css";');
    expect(ds.body).toContain(".ds-panel--padded");

    const buttonCss = sendInProcessRequest("/design-system/components/button/component.css");
    expect(buttonCss.status).toBe(200);
    expect(buttonCss.headers["content-type"]).toBe("text/css; charset=utf-8");
    expect(buttonCss.body).toContain(".ds-btn");

    const dashboard = sendInProcessRequest("/example/dashboard.html");
    expect(dashboard.status).toBe(200);
    expect(dashboard.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(dashboard.body).toContain("../design-system/design-system.css");

    const components = sendInProcessRequest("/design-system/components.html");
    expect(components.status).toBe(200);
    expect(components.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(components.headers["content-security-policy"]).toContain("form-action 'none'");
    expect(components.headers["content-security-policy"]).toContain("script-src 'none'");
    expect(components.body).toContain("Base components");

    const layout = sendInProcessRequest("/design-system/layouts/sidebar-workspace.html");
    expect(layout.status).toBe(200);
    expect(layout.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(layout.body).toContain("Sidebar workspace");
  });

  it("rejects non-allowlisted repo files and path traversal", () => {
    const pkg = sendInProcessRequest("/package.json");
    expect([403, 404]).toContain(pkg.status);

    const traversal = sendInProcessRequest("/../etc/passwd");
    expect([403, 404]).toContain(traversal.status);

    const encodedTraversal = sendInProcessRequest("/example/%2e%2e/package.json");
    expect([403, 404]).toContain(encodedTraversal.status);
  });

  it("rejects non-GET/HEAD requests with 405", () => {
    const res = sendInProcessRequest("/example/", "POST");

    expect(res.status).toBe(405);
  });
});
