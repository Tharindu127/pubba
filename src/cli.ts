#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { documentDataset, fromDocument, type PubbaDocument } from "./document.ts";
import { evaluate, formatLint, formatReport, generateCases, lint, pct, regressions, type Baseline, type QueryCase, type TrailCase } from "./eval/index.ts";
import { toJsonLd, toKnowledge, toLlmsTxt, toSitemapEntries, toSitemapXml, validateJsonLd } from "./exports/index.ts";
import { compileBundle } from "./bundle.ts";
import { serve, serveMcp } from "./serve.ts";
import { claude, createAI, gemini, openai, type AIProvider } from "./ai.ts";
import { VERSION } from "./version.ts";
import { loadBundle } from "./index.ts";

const HELP = `pubba: a knowledge graph for showroom sites

Usage:
  pubba compile  <pubba.json> --out <file> [--with-data]   the bundle every runtime loads
  pubba serve    <pubba.json|bundle> [--port 8787] [--host 127.0.0.1] [--cors <origin>]   read-only HTTP API
                 [--ai claude|openai|gemini] [--ai-model <id>] [--ai-knowledge <file>] [--ai-daily <n>] [--ai-per-visitor <n per hour>]
                 [--ai-off-file <path>] [--trust-proxy [<how many>]]   the site's AI for questions the guide can't answer;
                 keys from ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY; the AI is off while the off-file exists
  pubba mcp      <pubba.json|bundle> [--name <server name>]   MCP server over stdio, for AI assistants
  pubba inspect  <pubba.json>                    counts of entities and links, by type and kind
  pubba preview  <pubba.json>                    the mapping as Markdown tables, for review before writing
  pubba match    <pubba.json> "<query>"          what a typed query means
  pubba related  <pubba.json> <id>               related items, with reasons
  pubba next     <pubba.json> <id> [<id>...]     what next after a trail
  pubba eval     <pubba.json> [--queries <file>] [--trails <file>] [--generated] [--baseline <file>] [--update-baseline] [--json]
                 --generated adds cases derived from the content itself, so the set grows with it
  pubba generate <pubba.json> [--out-dir <dir>]  write the generated cases, to read or to keep
  pubba lint     <pubba.json>                    content problems that cost accuracy; exits 1 on errors
  pubba jsonld   <pubba.json> [--base-url <url>] [--item-list <type>] [--breadcrumb <id>] [--occupations] [--out <file>]
  pubba llms     <pubba.json> [--base-url <url>] [--full] [--out <file>]   llms.txt, or llms-full.txt with --full
  pubba knowledge <pubba.json> [--base-url <url>] [--out <file>]   the graph as one JSON file for AI assistants
  pubba sitemap  <pubba.json> --base-url <url> [--json] [--out <file>]   sitemap.xml entries for every page

A pubba.json holds { preset, presetOptions, portfolio | entities + links, config }.
"portfolio" may be a path to a JSON file, relative to the pubba.json.`;

const readJson = <T,>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;

function readDocument(path: string): PubbaDocument {
  const doc = readJson<PubbaDocument & { portfolio?: unknown }>(path);
  if (typeof doc.portfolio === "string") doc.portfolio = readJson(resolve(dirname(path), doc.portfolio));
  return doc as PubbaDocument;
}

/** A pubba.json, or a compiled bundle (answers exactly as a runtime would). */
const load = (path: string) => {
  const raw = readJson<Record<string, unknown>>(path);
  return typeof raw.format === "number" && Array.isArray(raw.links) ? loadBundle(raw) : fromDocument(readDocument(path));
};
const documentDatasetFor = (path: string) => documentDataset(readDocument(path));

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function write(text: string, out?: string) {
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
}

function main(argv: string[]): number {
  const [command, file, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || !file) {
    console.log(HELP);
    return command && command !== "help" && command !== "--help" ? 1 : 0;
  }
  const pubba = load(file);
  switch (command) {
    case "serve": {
      const port = Number(flag(rest, "--port") ?? 8787);
      const host = flag(rest, "--host") ?? "127.0.0.1";
      const cors = flag(rest, "--cors");
      const kind = flag(rest, "--ai");
      const proxies = flag(rest, "--trust-proxy");
      const trustProxy = proxies !== undefined && /^\d+$/.test(proxies) ? Number(proxies) : rest.includes("--trust-proxy");
      let ai: ReturnType<typeof createAI> | undefined;
      if (kind) {
        const provider = aiProvider(kind, flag(rest, "--ai-model"));
        if (typeof provider === "string") return fail(provider);
        const offFile = flag(rest, "--ai-off-file");
        const knowledgePath = flag(rest, "--ai-knowledge");
        const daily = Number(flag(rest, "--ai-daily"));
        const hourly = Number(flag(rest, "--ai-per-visitor"));
        ai = createAI(pubba, {
          provider,
          ...(knowledgePath ? { knowledge: readJson<Record<string, unknown>>(knowledgePath) } : {}),
          ...(offFile ? { enabled: () => !existsSync(offFile) } : {}),
          ...(daily > 0 ? { perDay: daily } : {}),
          ...(hourly > 0 ? { perVisitor: { max: hourly, windowMs: 3_600_000 } } : {}),
          onOutcome: (o) => console.error(`ai ${o.provider} ${o.outcome}${o.ms === undefined ? "" : ` ${o.ms}ms`}${o.detail ? ` (${o.detail})` : ""}`),
        });
      }
      serve(pubba, { port, host, ...(cors ? { cors } : {}), ...(ai ? { ai } : {}), trustProxy }).on("listening", () =>
        console.error(`pubba ${VERSION} on http://${host}:${port}  (GET /match?query=… /next?trail=a,b /related?id=… /ask?query=… /explain?from=…&to=…${ai ? " /ai?query=…" : ""})`)
      );
      return -1;
    }
    case "mcp": {
      serveMcp(pubba, process.stdin, process.stdout, flag(rest, "--name") ?? "pubba");
      return -1;
    }
    case "compile": {
      const out = flag(rest, "--out");
      if (!out) return fail("pubba compile: --out <file> is required");
      const bundle = compileBundle(pubba.graph, { withData: rest.includes("--with-data") });
      writeFileSync(out, `${JSON.stringify(bundle)}\n`);
      console.log(`${bundle.entities.length + bundle.unlinked.length} entities and ${bundle.links.length} links written to ${out} (bundle format ${bundle.format}).`);
      return 0;
    }
    case "inspect": {
      const byType: Record<string, number> = {};
      const byKind: Record<string, number> = {};
      for (const e of pubba.graph.entities.values()) byType[e.type] = (byType[e.type] ?? 0) + 1;
      for (const l of pubba.graph.links) byKind[`${l.kind}${l.rule ? " (derived)" : ""}`] = (byKind[`${l.kind}${l.rule ? " (derived)" : ""}`] ?? 0) + 1;
      console.log(JSON.stringify({ entities: pubba.graph.entities.size, links: pubba.graph.links.length, byType, byKind }, null, 2));
      return 0;
    }
    case "preview": {
      const g = pubba.graph;
      const cell = (x: string) => x.replace(/\|/g, "\\|");
      const lines = ["## Entities", "", "| id | type | label | aliases | weight |", "| --- | --- | --- | --- | --- |"];
      for (const e of g.entities.values()) lines.push(`| ${cell(e.id)} | ${e.type} | ${cell(e.label)} | ${cell((e.aliases ?? []).join(", "))} | ${e.weight ?? ""} |`);
      lines.push("", "## Links", "", "| from | kind | to | weight | via | source |", "| --- | --- | --- | --- | --- | --- |");
      for (const l of g.links) lines.push(`| ${cell(l.from)} | ${l.kind} | ${cell(l.to)} | ${l.weight.toFixed(2)} | ${cell(l.via?.join(", ") ?? "")} | ${l.rule ? `rule ${l.rule}` : "content"} |`);
      const kept = new Set(g.entities.keys());
      const dropped = documentDatasetFor(file).entities.filter((e) => !kept.has(e.id));
      if (dropped.length) lines.push("", `No links, so never suggested (queries still find them): ${dropped.map((e) => e.id).join(", ")}`);
      console.log(lines.join("\n"));
      return 0;
    }
    case "match": {
      const m = pubba.match(rest.join(" "));
      console.log(JSON.stringify({ intent: m.intent, entity: m.entity?.id ?? null, score: m.match?.score, reason: m.match?.reason, similar: m.similar.map((s) => ({ id: s.entity.id, reason: s.reason, text: s.text })) }, null, 2));
      return 0;
    }
    case "related": {
      const id = rest[0] ?? "";
      if (!pubba.get(id)) return fail(`no entity ${id}`);
      console.log(JSON.stringify(pubba.related(id).map((r) => ({ id: r.entity.id, weight: Number(r.weight.toFixed(3)), reason: r.reason, text: r.text })), null, 2));
      return 0;
    }
    case "next": {
      const trail = rest.filter((a, i) => !a.startsWith("--") && !rest[i - 1]?.startsWith("--"));
      console.log(JSON.stringify(pubba.next(trail, { limit: Number(flag(rest, "--limit") ?? 3) }).map((s) => ({ id: s.entity.id, score: Number(s.score.toFixed(3)), reason: s.reason, text: s.text })), null, 2));
      return 0;
    }
    case "eval": {
      const qPath = flag(rest, "--queries");
      const tPath = flag(rest, "--trails");
      const bPath = flag(rest, "--baseline");
      const generated = rest.includes("--generated") ? generateCases(pubba) : { queries: [], trails: [] };
      const report = evaluate(pubba, {
        queries: [...(qPath ? readJson<QueryCase[]>(qPath) : []), ...generated.queries],
        trails: [...(tPath ? readJson<TrailCase[]>(tPath) : []), ...generated.trails],
      });
      if (generated.queries.length) console.error(`(+ ${generated.queries.length} generated queries and ${generated.trails.length} generated trails)`);
      if (rest.includes("--json")) console.log(JSON.stringify(report, null, 2));
      else console.log(formatReport(report));
      if (!bPath) return 0;
      if (rest.includes("--update-baseline")) {
        const next: Baseline = { matching: Number(report.matching.score.toFixed(3)), suggestions: Number(report.suggestions.score.toFixed(3)) };
        if (report.intents) next.intents = Number(report.intents.score.toFixed(3));
        writeFileSync(bPath, `${JSON.stringify(next, null, 2)}\n`);
        console.log(`\nBaseline updated: matching ${pct(next.matching)}, suggestions ${pct(next.suggestions)}${next.intents === undefined ? "" : `, intents ${pct(next.intents)}`}.`);
        return 0;
      }
      const drops = regressions(report, readJson<Baseline>(bPath));
      if (drops.length) {
        console.error(`\nScore dropped:\n  ${drops.join("\n  ")}`);
        return 1;
      }
      console.log("\nAt or above the baseline.");
      return 0;
    }
    case "generate": {
      const { queries, trails } = generateCases(pubba);
      const dir = flag(rest, "--out-dir");
      if (!dir) {
        console.log(JSON.stringify({ queries, trails }, null, 2));
        return 0;
      }
      writeFileSync(resolve(dir, "queries.generated.json"), `${JSON.stringify(queries, null, 2)}\n`);
      writeFileSync(resolve(dir, "trails.generated.json"), `${JSON.stringify(trails, null, 2)}\n`);
      console.log(`${queries.length} queries and ${trails.length} trails written to ${dir}.`);
      return 0;
    }
    case "lint": {
      const issues = lint(pubba, documentDatasetFor(file));
      console.log(formatLint(issues));
      return issues.some((i) => i.level === "error") ? 1 : 0;
    }
    case "jsonld": {
      const baseUrl = flag(rest, "--base-url");
      const itemList = flag(rest, "--item-list");
      const breadcrumb = flag(rest, "--breadcrumb");
      const doc = toJsonLd(pubba.graph, {
        ...(baseUrl ? { baseUrl } : {}),
        ...(itemList ? { itemList } : {}),
        ...(breadcrumb ? { breadcrumb } : {}),
        occupations: rest.includes("--occupations"),
      });
      const problems = validateJsonLd(doc);
      write(`${JSON.stringify(doc, null, 2)}\n`, flag(rest, "--out"));
      if (problems.length) return fail(`JSON-LD problems:\n  ${problems.join("\n  ")}`);
      return 0;
    }
    case "llms": {
      const baseUrl = flag(rest, "--base-url");
      write(toLlmsTxt(pubba.graph, { ...(baseUrl ? { baseUrl } : {}), full: rest.includes("--full") }), flag(rest, "--out"));
      return 0;
    }
    case "knowledge": {
      const baseUrl = flag(rest, "--base-url");
      write(`${JSON.stringify(toKnowledge(pubba.graph, baseUrl ? { baseUrl } : {}), null, 2)}\n`, flag(rest, "--out"));
      return 0;
    }
    case "sitemap": {
      const baseUrl = flag(rest, "--base-url");
      if (!baseUrl) return fail("pubba sitemap: --base-url <url> is required");
      const entries = toSitemapEntries(pubba.graph, { baseUrl });
      write(rest.includes("--json") ? `${JSON.stringify(entries, null, 2)}\n` : toSitemapXml(entries), flag(rest, "--out"));
      return 0;
    }
    default:
      console.log(HELP);
      return 1;
  }
}

/** The provider `--ai` names, with its key from the environment, or what is missing. */
function aiProvider(kind: string, model: string | undefined): AIProvider | string {
  const key = (name: string) => process.env[name]?.trim();
  switch (kind) {
    case "claude": {
      const apiKey = key("ANTHROPIC_API_KEY");
      return apiKey ? claude({ apiKey, ...(model ? { model } : {}) }) : "pubba serve --ai claude: set ANTHROPIC_API_KEY";
    }
    case "openai": {
      const apiKey = key("OPENAI_API_KEY");
      if (!apiKey) return "pubba serve --ai openai: set OPENAI_API_KEY";
      return model ? openai({ apiKey, model }) : "pubba serve --ai openai: --ai-model <id> is required";
    }
    case "gemini": {
      const apiKey = key("GEMINI_API_KEY");
      if (!apiKey) return "pubba serve --ai gemini: set GEMINI_API_KEY";
      return model ? gemini({ apiKey, model }) : "pubba serve --ai gemini: --ai-model <id> is required";
    }
    default:
      return `pubba serve: --ai must be claude, openai or gemini, not "${kind}"`;
  }
}

function fail(message: string): number {
  console.error(message);
  return 1;
}

// Servers keep running (-1); every other command sets the exit code.
const code = main(process.argv.slice(2));
if (code >= 0) process.exitCode = code;
