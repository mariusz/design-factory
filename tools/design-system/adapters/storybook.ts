import { createHash } from "node:crypto";
import { lookup as dnsLookupCallback } from "node:dns";
import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import path from "node:path";
import { z } from "zod";

import { type DesignSystemIR, type IRComponent, parseDesignSystemIR } from "../ir.ts";
import { loadDesignSystemSource, sanitizeProvenanceUrl } from "../source.ts";
import {
  extractFontFamiliesFromTokenMap,
  extractRootTokenMap,
  normalizeTokenEntries,
} from "../tokens.ts";
import { parseFigmaPayloadToIR } from "./figma.ts";

export type StorybookAdapterOptions = {
  readonly storybookDir?: string;
  readonly storybookUrl?: string;
  readonly tokensPath?: string;
  readonly root?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: typeof fetch;
};

const MAX_REMOTE_MANIFEST_BYTES = 10 * 1024 * 1024;
const REMOTE_FETCH_TIMEOUT_MS = 15_000;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a >= 224) return true; // Multicast (224.0.0.0/4) & reserved (240.0.0.0/4)
  if (a === 127 && ip !== "127.0.0.1") return true;
  return false;
}

function expandIpv6Hextets(ipv6: string): number[] | null {
  const noZone = ipv6.toLowerCase().split("%")[0] ?? "";
  let normalized = noZone;
  const ipv4Tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (ipv4Tail?.[1] !== undefined) {
    const octets = ipv4Tail[1].split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const [o0 = 0, o1 = 0, o2 = 0, o3 = 0] = octets;
    const hi = ((o0 << 8) | o1).toString(16);
    const lo = ((o2 << 8) | o3).toString(16);
    normalized = `${normalized.slice(0, ipv4Tail.index)}:${hi}:${lo}`;
  }

  const sides = normalized.split("::");
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(":").filter((p) => p.length > 0) : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(":").filter((p) => p.length > 0) : [];
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 ? missing !== 0 : missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (full.length !== 8) return null;
  const hextets = full.map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : Number.NaN));
  return hextets.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? hextets : null;
}

function isPrivateOrReservedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (lower === "metadata.google.internal") return true;

  const ipVersion = isIP(lower);
  if (ipVersion === 4) {
    return isPrivateIpv4(lower);
  }
  if (ipVersion === 6) {
    const h = expandIpv6Hextets(lower);
    if (h === null) return true;
    const [h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0, h6 = 0, h7 = 0] = h;
    // Allow ::1 through here; loopback policy is enforced separately via allowLocalDev
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && h7 === 1) {
      return false;
    }
    // Unspecified (::) and IPv4-compatible (::/96)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return true;
    // IPv4-mapped (::ffff:0:0/96)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
      const v4 = `${(h6 >> 8) & 0xff}.${h6 & 0xff}.${(h7 >> 8) & 0xff}.${h7 & 0xff}`;
      return v4 === "127.0.0.1" || isPrivateIpv4(v4);
    }
    // RFC 2765 IPv4-translated (::ffff:0:0:0/96), NAT64 (64:ff9b::/96), Discard (100::/64)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) return true;
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return true;
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
    // 6to4 (2002::/16), Unique-local (fc00::/7), Link-local (fe80::/10), Multicast (ff00::/8)
    if (h0 === 0x2002) return true;
    if ((h0 & 0xfe00) === 0xfc00) return true;
    if ((h0 & 0xffc0) === 0xfe80) return true;
    if ((h0 & 0xff00) === 0xff00) return true;
    return false;
  }

  return false;
}

function isLocalDevHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1";
}

function fetchBoundedJsonWithPinnedLookup(
  urlString: string,
  authHeader: string | undefined,
  allowLocalDev: boolean,
): Promise<{ readonly status: number; readonly body: unknown }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const transport = parsed.protocol === "https:" ? https : http;
    const signal = AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS);

    const validatedLookup: NonNullable<http.RequestOptions["lookup"]> = (
      hostname,
      lookupOptions,
      callback,
    ) => {
      dnsLookupCallback(hostname, { ...lookupOptions, all: true }, (err, addresses) => {
        if (err !== null) {
          callback(err, "", 4);
          return;
        }
        const list = Array.isArray(addresses) ? addresses : [];
        if (list.length === 0) {
          callback(new Error(`DNS lookup returned no addresses for "${hostname}"`), "", 4);
          return;
        }
        for (const entry of list) {
          const isLoopback = entry.address === "127.0.0.1" || entry.address === "::1";
          if ((!allowLocalDev && isLoopback) || isPrivateOrReservedHost(entry.address)) {
            callback(
              new Error(
                `Refusing Storybook URL "${urlString}" because "${hostname}" resolves to a private or loopback address.`,
              ),
              "",
              4,
            );
            return;
          }
        }
        const first = list[0];
        if (lookupOptions.all) {
          callback(null, list);
        } else if (first !== undefined) {
          callback(null, first.address, first.family);
        }
      });
    };

    const req = transport.request(
      parsed,
      {
        method: "GET",
        signal,
        lookup: validatedLookup,
        headers: authHeader !== undefined ? { Authorization: authHeader } : {},
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          reject(new Error(`Refusing redirect (HTTP ${status}) when fetching Storybook manifest`));
          return;
        }

        const contentLength = res.headers["content-length"];
        if (contentLength !== undefined && Number(contentLength) > MAX_REMOTE_MANIFEST_BYTES) {
          res.destroy();
          reject(
            new Error(`Storybook manifest exceeds maximum allowed size (${MAX_REMOTE_MANIFEST_BYTES} bytes)`),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > MAX_REMOTE_MANIFEST_BYTES) {
            res.destroy();
            reject(
              new Error(`Storybook manifest exceeds maximum allowed size (${MAX_REMOTE_MANIFEST_BYTES} bytes)`),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (status === 404) {
            resolve({ status, body: null });
            return;
          }
          if (status < 200 || status >= 300) {
            resolve({ status, body: null });
            return;
          }
          try {
            resolve({ status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
          } catch (parseErr) {
            reject(parseErr);
          }
        });
        res.on("error", reject);
      },
    );

    req.on("error", reject);
    req.end();
  });
}

async function readBoundedManifestResponse(response: Response): Promise<unknown> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > MAX_REMOTE_MANIFEST_BYTES) {
    throw new Error(`Storybook manifest exceeds maximum allowed size (${MAX_REMOTE_MANIFEST_BYTES} bytes)`);
  }

  const reader = response.body?.getReader();
  if (reader === undefined) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_REMOTE_MANIFEST_BYTES) {
      throw new Error(`Storybook manifest exceeds maximum allowed size (${MAX_REMOTE_MANIFEST_BYTES} bytes)`);
    }
    return JSON.parse(text);
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_REMOTE_MANIFEST_BYTES) {
      await reader.cancel();
      throw new Error(`Storybook manifest exceeds maximum allowed size (${MAX_REMOTE_MANIFEST_BYTES} bytes)`);
    }
    chunks.push(value);
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const storyEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    title: z.string().min(1),
    importPath: z.string().optional(),
    type: z.enum(["story", "docs"]).optional(),
    tags: z.array(z.string()).optional(),
  })
  .passthrough();

const indexV5Schema = z
  .object({
    v: z.number(),
    entries: z.record(z.string(), storyEntrySchema),
  })
  .passthrough();

const storiesLegacySchema = z
  .object({
    v: z.number().optional(),
    stories: z.record(z.string(), storyEntrySchema),
  })
  .passthrough();

function sanitizeStoryImportPath(rawPath: string | undefined): string | undefined {
  if (rawPath === undefined) return undefined;
  const trimmed = rawPath.trim().split("?")[0]?.split("#")[0] ?? "";
  if (
    trimmed.length === 0 ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ||
    /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(trimmed) ||
    trimmed.includes("..") ||
    /[\0\r\n]/.test(trimmed) ||
    /<!--|-->/.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

function slugifySegment(value: string): string {
  const slug = value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return slug.length > 0 ? slug : "component";
}

function parseStoryTitle(title: string): {
  readonly exactKey: string;
  readonly fullKey: string;
  readonly leafSlug: string;
  readonly fullSlug: string;
  readonly displayTitle: string;
  readonly category?: string;
} {
  const segments = title
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const displayTitle = segments[segments.length - 1] ?? title.trim();
  const category = segments.length > 1 ? segments[0]?.toLowerCase() : undefined;
  const leafSlug = slugifySegment(displayTitle);
  const fullSlug = slugifySegment(segments.join("-"));

  return {
    exactKey: segments.join("/"),
    fullKey: segments.map(slugifySegment).join("/"),
    leafSlug,
    fullSlug,
    displayTitle,
    ...(category !== undefined ? { category } : {}),
  };
}

function loadTokensFromFile(tokensPath: string): {
  readonly tokens: Record<string, string>;
  readonly modes?: Record<string, Record<string, string>>;
  readonly typeFamilies: string[];
} {
  const raw = readFileSync(tokensPath, "utf8");
  if (tokensPath.endsWith(".json")) {
    const ir = parseFigmaPayloadToIR(JSON.parse(raw));
    return {
      tokens: ir.tokens,
      ...(ir.modes !== undefined ? { modes: ir.modes } : {}),
      typeFamilies: ir.typeFamilies,
    };
  }

  const rootMap = extractRootTokenMap(raw, { includeAnyCase: true });
  const entries = [...rootMap.entries()].map(([rawName, value]) => ({ rawName, value }));
  const normalized = normalizeTokenEntries(entries);
  if (normalized.errors.length > 0) {
    throw new Error(`Storybook token CSS normalization failed: ${normalized.errors.join("; ")}`);
  }

  return {
    tokens: normalized.tokens,
    typeFamilies: extractFontFamiliesFromTokenMap(normalized.tokens),
  };
}

function parseManifestEntries(rawManifest: unknown): readonly z.infer<typeof storyEntrySchema>[] {
  const v5 = indexV5Schema.safeParse(rawManifest);
  if (v5.success) {
    return Object.values(v5.data.entries);
  }

  const legacy = storiesLegacySchema.safeParse(rawManifest);
  if (legacy.success) {
    return Object.values(legacy.data.stories);
  }

  throw new Error("Unrecognized Storybook manifest; expected index.json (v5 entries) or stories.json (stories)");
}

function resolveLocalManifest(storybookDir: string): { readonly manifestPath: string; readonly searchDir: string } {
  if (existsSync(storybookDir) && statSync(storybookDir).isFile()) {
    return { manifestPath: storybookDir, searchDir: path.dirname(storybookDir) };
  }

  const candidates = [
    path.join(storybookDir, "index.json"),
    path.join(storybookDir, "storybook-static", "index.json"),
    path.join(storybookDir, "stories.json"),
    path.join(storybookDir, "storybook-static", "stories.json"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return { manifestPath: candidate, searchDir: path.dirname(candidate) };
    }
  }

  throw new Error(
    `No Storybook index.json or stories.json found in "${storybookDir}". Run "npx storybook index" in your Storybook project or pass a built storybook-static directory.`,
  );
}

function safeRefForPath(targetPath: string, root?: string): string {
  if (root !== undefined) {
    const rel = path.relative(path.resolve(root), path.resolve(targetPath));
    if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join("/");
    }
  }
  return path.basename(targetPath);
}

export async function loadStorybookDesignSystem(
  options: StorybookAdapterOptions,
): Promise<DesignSystemIR> {
  let rawManifest: unknown;
  let componentRef: string;
  let discoveredTokensPath = options.tokensPath;

  if (options.storybookDir !== undefined) {
    const { manifestPath, searchDir } = resolveLocalManifest(options.storybookDir);
    rawManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    componentRef = safeRefForPath(manifestPath, options.root);

    if (discoveredTokensPath === undefined) {
      const candidateTokens = path.join(searchDir, "tokens.css");
      if (existsSync(candidateTokens)) {
        discoveredTokensPath = candidateTokens;
      }
    }
  } else if (options.storybookUrl !== undefined) {
    const cleanBase = sanitizeProvenanceUrl(options.storybookUrl);
    const rawParsed = new URL(options.storybookUrl);

    if (rawParsed.username !== "" || rawParsed.password !== "") {
      throw new Error(
        "Refusing embedded credentials in --storybook-url. Pass authentication via STORYBOOK_AUTH_HEADER or STORYBOOK_TOKEN environment variables instead.",
      );
    }

    if (rawParsed.protocol === "http:" && !isLocalDevHost(rawParsed.hostname)) {
      throw new Error(
        `Refusing insecure HTTP Storybook URL "${cleanBase}". Use https:// for remote Storybook instances (http:// is allowed only for localhost/127.0.0.1).`,
      );
    }

    if (isPrivateOrReservedHost(rawParsed.hostname)) {
      throw new Error(
        `Refusing Storybook URL targeting private or reserved address "${rawParsed.hostname}".`,
      );
    }

    componentRef = cleanBase;
    const env = options.env ?? process.env;
    const rawAuth =
      env["STORYBOOK_AUTH_HEADER"]?.trim() ||
      (env["STORYBOOK_TOKEN"]?.trim() ? `Bearer ${env["STORYBOOK_TOKEN"].trim()}` : undefined);

    let authHeader: string | undefined;
    if (rawAuth !== undefined) {
      const allowedOrigin = env["STORYBOOK_AUTH_ORIGIN"]?.trim();
      const targetOrigin = new URL(cleanBase).origin;
      if (!allowedOrigin || new URL(allowedOrigin).origin !== targetOrigin) {
        throw new Error(
          `Refusing to send STORYBOOK_TOKEN/STORYBOOK_AUTH_HEADER to "${targetOrigin}" without matching STORYBOOK_AUTH_ORIGIN="${targetOrigin}".`,
        );
      }
      authHeader = rawAuth;
    }

    const buildManifestUrl = (fileName: "index.json" | "stories.json") => {
      const parsed = new URL(cleanBase);
      parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/${fileName}`;
      return parsed.toString();
    };

    if (options.fetchImpl !== undefined) {
      const fetchFn = options.fetchImpl;
      const fetchManifest = async (fileName: "index.json" | "stories.json") => {
        try {
          return await fetchFn(buildManifestUrl(fileName), {
            redirect: "error",
            signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
            ...(authHeader !== undefined ? { headers: { Authorization: authHeader } } : {}),
          });
        } catch {
          throw new Error(
            `Network error fetching Storybook manifest from ${cleanBase}. Run "npx storybook index" locally and pass --storybook-dir <dir> instead.`,
          );
        }
      };

      let response = await fetchManifest("index.json");
      if (response.status === 404) {
        response = await fetchManifest("stories.json");
      }

      if (!response.ok) {
        throw new Error(
          `Failed to fetch Storybook manifest from ${cleanBase} (HTTP ${response.status}). Run "npx storybook index" locally and pass --storybook-dir <dir> instead.`,
        );
      }

      rawManifest = await readBoundedManifestResponse(response);
    } else {
      const allowLocalDev = isLocalDevHost(rawParsed.hostname);
      const fetchPinned = async (fileName: "index.json" | "stories.json") => {
        try {
          return await fetchBoundedJsonWithPinnedLookup(
            buildManifestUrl(fileName),
            authHeader,
            allowLocalDev,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            error instanceof SyntaxError ||
            message.includes("private or loopback") ||
            message.includes("Refusing redirect") ||
            message.includes("exceeds maximum allowed size")
          ) {
            throw error;
          }
          throw new Error(
            `Network error fetching Storybook manifest from ${cleanBase}. Run "npx storybook index" locally and pass --storybook-dir <dir> instead.`,
          );
        }
      };

      let result = await fetchPinned("index.json");
      if (result.status === 404) {
        result = await fetchPinned("stories.json");
      }
      if (result.status < 200 || result.status >= 300) {
        throw new Error(
          `Failed to fetch Storybook manifest from ${cleanBase} (HTTP ${result.status}). Run "npx storybook index" locally and pass --storybook-dir <dir> instead.`,
        );
      }
      rawManifest = result.body;
    }
  } else {
    throw new Error("Storybook source requires either --storybook-dir <dir> or --storybook-url <url>");
  }

  const entries = parseManifestEntries(rawManifest);
  const groupedByExactTitle = new Map<
    string,
    {
      readonly fullKey: string;
      readonly leafSlug: string;
      readonly fullSlug: string;
      readonly title: string;
      readonly category?: string;
      readonly variants: Set<string>;
      readonly importPath?: string;
    }
  >();

  for (const entry of entries) {
    if (entry.type === "docs" || entry.tags?.includes("docs-only")) continue;

    const parsed = parseStoryTitle(entry.title);
    const existing = groupedByExactTitle.get(parsed.exactKey);
    if (existing !== undefined) {
      existing.variants.add(entry.name);
      continue;
    }

    const safeImport = sanitizeStoryImportPath(entry.importPath);
    groupedByExactTitle.set(parsed.exactKey, {
      fullKey: parsed.fullKey,
      leafSlug: parsed.leafSlug,
      fullSlug: parsed.fullSlug,
      title: parsed.displayTitle,
      ...(parsed.category !== undefined ? { category: parsed.category } : {}),
      variants: new Set([entry.name]),
      ...(safeImport !== undefined ? { importPath: safeImport } : {}),
    });
  }

  // Preserve previously assigned title -> slug mappings AND reserve all retained prior slugs
  // so adding a new colliding leaf title (e.g. Filters/Chip) never renames or hijacks an existing bundle.
  const existingSource = options.root !== undefined ? loadDesignSystemSource(options.root) : null;
  const priorSlugs = existingSource?.storybookSlugs ?? {};
  const assignedSlugs = new Map<string, string>();
  const claimedSlugs = new Set<string>(Object.values(priorSlugs));

  const sortedGrouped = [...groupedByExactTitle.entries()].sort(([a], [b]) => a.localeCompare(b));

  // Derive a sibling-independent canonical key for each exact title so adding/removing
  // a similar title (e.g. "Forms/Text Field" alongside "Forms/TextField") never shifts keys.
  const fullKeyCounts = new Map<string, number>();
  for (const [, data] of sortedGrouped) {
    fullKeyCounts.set(data.fullKey, (fullKeyCounts.get(data.fullKey) ?? 0) + 1);
  }

  const canonicalKeyForExact = (exactKey: string, fullKey: string): string => {
    const digest = createHash("sha256").update(exactKey, "utf8").digest("hex").slice(0, 8);
    return `${fullKey}-${digest}`;
  };

  const titleKeysByExact = new Map<string, string>();
  const migratedLegacySlugs = new Set<string>();
  for (const [exactKey, data] of sortedGrouped) {
    const canonicalKey = canonicalKeyForExact(exactKey, data.fullKey);
    titleKeysByExact.set(exactKey, canonicalKey);

    if (Object.hasOwn(priorSlugs, canonicalKey)) {
      const exactPrior = priorSlugs[canonicalKey];
      if (exactPrior !== undefined) {
        assignedSlugs.set(exactKey, exactPrior);
      }
    } else if (
      (fullKeyCounts.get(data.fullKey) ?? 0) === 1 &&
      Object.hasOwn(priorSlugs, data.fullKey)
    ) {
      const legacyPrior = priorSlugs[data.fullKey];
      if (legacyPrior !== undefined && !migratedLegacySlugs.has(legacyPrior)) {
        assignedSlugs.set(exactKey, legacyPrior);
        migratedLegacySlugs.add(legacyPrior);
      }
    }
  }

  const leafCounts = new Map<string, number>();
  for (const [exactKey, data] of sortedGrouped) {
    if (assignedSlugs.has(exactKey)) continue;
    leafCounts.set(data.leafSlug, (leafCounts.get(data.leafSlug) ?? 0) + 1);
  }

  const nextSuffix = new Map<string, number>();
  const allocateUniqueSlug = (preferred: string): string => {
    if (!claimedSlugs.has(preferred)) {
      claimedSlugs.add(preferred);
      return preferred;
    }
    let counter = nextSuffix.get(preferred) ?? 2;
    while (claimedSlugs.has(`${preferred}-${counter}`)) {
      counter += 1;
    }
    const next = `${preferred}-${counter}`;
    nextSuffix.set(preferred, counter + 1);
    claimedSlugs.add(next);
    return next;
  };

  const storybookSlugs: Record<string, string> = {};
  const components: IRComponent[] = sortedGrouped
    .map(([exactKey, data]) => {
      let slug = assignedSlugs.get(exactKey);
      if (slug === undefined) {
        const canUseLeaf =
          (leafCounts.get(data.leafSlug) ?? 0) === 1 && !claimedSlugs.has(data.leafSlug);
        slug = canUseLeaf ? allocateUniqueSlug(data.leafSlug) : allocateUniqueSlug(data.fullSlug);
      }
      const titleKey = titleKeysByExact.get(exactKey) ?? data.fullKey;
      storybookSlugs[titleKey] = slug;
      return {
        slug,
        title: data.title,
        ...(data.category !== undefined ? { category: data.category } : {}),
        variants: [...data.variants].sort(),
        description:
          data.importPath !== undefined
            ? `Storybook component sourced from \`${data.importPath}\`.`
            : `Storybook component imported from ${componentRef}.`,
      };
    })
    .sort((a, b) => a.slug.localeCompare(b.slug));

  const warnings: string[] = [];
  let tokens: Record<string, string> = {};
  let modes: Record<string, Record<string, string>> | undefined;
  let typeFamilies: string[] = [];
  let tokensRef: string | undefined;

  if (discoveredTokensPath !== undefined) {
    const loaded = loadTokensFromFile(discoveredTokensPath);
    const hasModes = Object.values(loaded.modes ?? {}).some((m) => Object.keys(m).length > 0);
    if (options.tokensPath !== undefined && Object.keys(loaded.tokens).length === 0 && !hasModes) {
      throw new Error(
        `Explicit --tokens file "${options.tokensPath}" yielded no :root or mode tokens.`,
      );
    }
    tokens = loaded.tokens;
    modes = loaded.modes;
    typeFamilies = loaded.typeFamilies;
    tokensRef = safeRefForPath(discoveredTokensPath, options.root);
  } else {
    warnings.push(
      "No --tokens CSS or JSON file was provided or discovered for Storybook; existing design-system/tokens.css values will be preserved.",
    );
  }

  const hasModes = Object.values(modes ?? {}).some((m) => Object.keys(m).length > 0);
  if (components.length === 0 && Object.keys(tokens).length === 0 && !hasModes) {
    throw new Error(
      `Storybook manifest at ${componentRef} contained no component stories and no tokens were provided. Pass a Storybook with non-docs stories or provide --tokens <css-or-json>.`,
    );
  }

  return parseDesignSystemIR({
    schemaVersion: "1",
    mode: "imported",
    source: {
      ...(tokensRef !== undefined ? { tokens: { kind: "storybook", ref: tokensRef } } : {}),
      ...(components.length > 0 ? { components: { kind: "storybook", ref: componentRef } } : {}),
      ...(Object.keys(storybookSlugs).length > 0 ? { storybookSlugs } : {}),
    },
    tokens,
    ...(modes !== undefined ? { modes } : {}),
    typeFamilies,
    components,
    ...(warnings.length > 0 ? { warnings } : {}),
  });
}
