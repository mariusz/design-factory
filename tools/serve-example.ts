import { readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type OutgoingHttpHeaders, type Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type ExampleRequest = {
  readonly url?: string | undefined;
  readonly method?: string | undefined;
};

export type ExampleResponse = {
  writeHead(statusCode: number, headers?: OutgoingHttpHeaders): unknown;
  end(chunk?: string | Buffer): unknown;
};

const DEFAULT_PORT = 4173;
const HOST = "127.0.0.1";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

function sendError(res: ExampleResponse, status: number, message: string, extraHeaders?: Record<string, string>): void {
  const body = `${message}\n`;
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function resolveContainedFile(candidate: string, allowedDir: string): string | null {
  try {
    const resolved = realpathSync(candidate);
    if (resolved !== allowedDir && !resolved.startsWith(`${allowedDir}${path.sep}`)) {
      return null;
    }
    const stats = statSync(resolved);
    if (!stats.isFile()) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

function resolveRequestTarget(decodedPath: string, repoRoot: string): string | null {
  if (decodedPath === "/tokens.css") {
    return resolveContainedFile(path.join(repoRoot, "tokens.css"), repoRoot);
  }

  if (decodedPath === "/design-system.css") {
    return resolveContainedFile(path.join(repoRoot, "design-system.css"), repoRoot);
  }

  if (decodedPath === "/example/" || decodedPath === "/example/index.html") {
    const exampleDir = resolveContainedDir(path.join(repoRoot, "example"), repoRoot);
    if (!exampleDir) {
      return null;
    }
    return resolveContainedFile(path.join(exampleDir, "index.html"), exampleDir);
  }

  if (decodedPath.startsWith("/example/")) {
    const exampleDir = resolveContainedDir(path.join(repoRoot, "example"), repoRoot);
    if (!exampleDir) {
      return null;
    }
    const relativeSubpath = decodedPath.slice("/example/".length);
    if (relativeSubpath.length === 0) {
      return resolveContainedFile(path.join(exampleDir, "index.html"), exampleDir);
    }
    return resolveContainedFile(path.join(exampleDir, relativeSubpath), exampleDir);
  }

  if (decodedPath.startsWith("/design-system/")) {
    const dsDir = resolveContainedDir(path.join(repoRoot, "design-system"), repoRoot);
    if (!dsDir) {
      return null;
    }
    const relativeSubpath = decodedPath.slice("/design-system/".length);
    if (relativeSubpath.length === 0) {
      return resolveContainedFile(path.join(dsDir, "components.html"), dsDir);
    }
    return resolveContainedFile(path.join(dsDir, relativeSubpath), dsDir);
  }

  return null;
}

function resolveContainedDir(candidate: string, allowedParent: string): string | null {
  try {
    const resolved = realpathSync(candidate);
    if (!resolved.startsWith(`${allowedParent}${path.sep}`)) {
      return null;
    }
    const stats = statSync(resolved);
    if (!stats.isDirectory()) {
      return null;
    }
    return resolved;
  } catch {
    return null;
  }
}

function hasTraversal(decodedPath: string): boolean {
  if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
    return true;
  }
  return decodedPath.split("/").some((segment) => segment === "..");
}

export function createExampleRequestHandler(
  root: string,
): (req: ExampleRequest, res: ExampleResponse) => void {
  const repoRoot = realpathSync(root);

  return (req: ExampleRequest, res: ExampleResponse) => {
    const method = req.method ?? "GET";
    if (method !== "GET" && method !== "HEAD") {
      sendError(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      return;
    }

    const rawUrl = req.url ?? "/";
    const rawPath = rawUrl.split("?")[0]?.split("#")[0] ?? "/";

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendError(res, 400, "Bad Request");
      return;
    }

    if (hasTraversal(decodedPath)) {
      sendError(res, 403, "Forbidden");
      return;
    }

    if (decodedPath === "/example") {
      res.writeHead(302, {
        Location: "/example/",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
      res.end();
      return;
    }

    const filePath = resolveRequestTarget(decodedPath, repoRoot);
    if (!filePath) {
      sendError(res, 404, "Not Found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = CONTENT_TYPES[ext] ?? "application/octet-stream";
    const body = readFileSync(filePath);

    const isDesignSystemRoute = decodedPath.startsWith("/design-system/");
    const csp = isDesignSystemRoute
      ? "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      : "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": body.byteLength,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": csp,
      "Cache-Control": "no-store",
    });

    if (method === "HEAD") {
      res.end();
      return;
    }

    res.end(body);
  };
}

/**
 * Creates a hardened local-only static HTTP server that serves `/example/` and `/tokens.css`
 * from `root` while rejecting path traversal, non-allowlisted files, and non-GET/HEAD methods.
 */
export function createExampleServer(root: string): Server {
  return createServer(createExampleRequestHandler(root));
}

function parsePort(argv: string[], env: NodeJS.ProcessEnv): number {
  let rawPort: string | undefined = env["PORT"];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port" && i + 1 < argv.length) {
      rawPort = argv[i + 1];
      break;
    }
    if (arg?.startsWith("--port=")) {
      rawPort = arg.slice("--port=".length);
      break;
    }
  }

  if (rawPort === undefined || rawPort === "") {
    return DEFAULT_PORT;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid port: ${rawPort}`);
  }
  return parsed;
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const port = parsePort(process.argv.slice(2), process.env);
  const server = createExampleServer(root);

  server.listen(port, HOST, () => {
    const address = server.address();
    const boundPort = typeof address === "object" && address ? address.port : port;
    process.stdout.write(`Serving example at http://${HOST}:${boundPort}/example/\n`);
  });
}
