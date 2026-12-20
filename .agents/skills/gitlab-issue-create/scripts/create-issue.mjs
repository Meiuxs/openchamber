import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage:
  GITLAB_TOKEN=<pat> node create-issue.mjs \\
    --instance https://gitlab.example.com --project group/repo \\
    --kind bug|feature --title "..." \\
    [--source external|internal|automation] [--priority P0|P1|P2|P3] \\
    [--impact-modules packages/ui,packages/web] \\
    [--target-branch release/2.8] [--body-file issue.md] \\
    [--label need-triage] [--ai-ready] [--dry-run] [--json]

Environment:
  GITLAB_TOKEN   personal access token with the api scope (required unless --dry-run)
  GITLAB_URL     default for --instance

Options:
  --source       issue source, default external; internal and automation require
                 the stricter internal sections
  --priority     optional priority P0, P1, P2 or P3
  --impact-modules  comma-separated modules or paths for the header
  --ai-ready     after creating the issue, add the ai-ready label so the
                 token's account becomes the automation triggerer
  --label NAME   label to apply at creation; repeatable
  --dry-run      print the body and planned requests, send nothing
  --json         print one JSON object instead of a sentence`;

const KINDS = new Set(['bug', 'feature']);
const SOURCES = new Set(['external', 'internal', 'automation']);
const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);

const EXTERNAL_SECTIONS = {
  bug: ['现象', '复现步骤', '期望结果', '验收标准', '实际结果', '环境', '证据', '影响范围', '可能根因（可选）', '审查要求'],
  feature: ['背景', '期望行为', '验收标准', '不做的范围', '使用方式与环境', '附件或参考', '依赖与风险', '审查要求'],
};

const INTERNAL_SECTIONS = {
  bug: ['现象', '复现步骤', '期望结果', '实际结果', '环境', '证据', '影响模块与范围', '验收标准', '不做的范围', '验证要求', '交付要求', '审查要求'],
  feature: ['背景与目标', '现状', '期望行为', '验收标准', '不做的范围', '影响模块与约束', '依赖与风险', '验证要求', '交付要求', '审查要求'],
};

const REQUIRED_SECTIONS = {
  external: {
    bug: ['现象', '复现步骤', '期望结果', '实际结果', '环境'],
    feature: ['背景', '期望行为', '验收标准', '不做的范围'],
  },
  internal: {
    bug: ['现象', '复现步骤', '期望结果', '实际结果', '环境', '证据', '影响模块与范围', '验收标准', '不做的范围', '验证要求', '交付要求'],
    feature: ['背景与目标', '现状', '期望行为', '验收标准', '不做的范围', '影响模块与约束', '依赖与风险', '验证要求', '交付要求'],
  },
};

REQUIRED_SECTIONS.automation = REQUIRED_SECTIONS.internal;
INTERNAL_SECTIONS.automation = INTERNAL_SECTIONS.internal;

const SECTION_ALIASES = {
  背景与目标: ['背景与目标', '背景'],
  影响模块与范围: ['影响模块与范围', '影响模块'],
  影响模块与约束: ['影响模块与约束', '影响模块'],
};

export const sectionsFor = (kind, source = 'external') => (
  source === 'external' ? EXTERNAL_SECTIONS[kind] : INTERNAL_SECTIONS[kind]
);

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

export const parseArgs = (argv) => {
  const parsed = { labels: [], aiReady: false, dryRun: false, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) fail(`Missing value for ${arg}`);
      index += 1;
      return next;
    };
    if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    } else if (arg === '--instance') parsed.instance = value();
    else if (arg === '--project') parsed.project = value();
    else if (arg === '--kind') parsed.kind = value();
    else if (arg === '--title') parsed.title = value();
    else if (arg === '--source') parsed.source = value();
    else if (arg === '--priority') parsed.priority = value();
    else if (arg === '--impact-modules') parsed.impactModules = value();
    else if (arg === '--target-branch') parsed.targetBranch = value();
    else if (arg === '--body-file') parsed.bodyFile = value();
    else if (arg === '--label') parsed.labels.push(value());
    else if (arg === '--ai-ready') parsed.aiReady = true;
    else if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--json') parsed.json = true;
    else fail(`Unknown option: ${arg}`);
  }
  return parsed;
};

const normalizeInstance = (raw) => {
  const value = String(raw ?? '').trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(value);
  } catch {
    fail('--instance must be an http(s) URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || url.search || url.hash || !url.hostname) {
    fail('--instance must be a plain http(s) URL without credentials, query, or fragment');
  }
  return url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, ''));
};

const singleLine = (name, value) => {
  const text = String(value ?? '').trim();
  if (!text) fail(`${name} is required`);
  if (/[\r\n]/.test(text)) fail(`${name} must be a single line`);
  return text;
};

const validateTargetBranch = (branch) => {
  const text = String(branch ?? '').trim();
  if (!text) return '';
  if (/[\s`~^:?*[\\]/.test(text) || text.startsWith('-') || text.endsWith('/') || text.includes('..')) {
    fail('--target-branch is not a valid Git branch name');
  }
  return text;
};

const normalizeSource = (source) => {
  const value = String(source ?? 'external').trim().toLowerCase() || 'external';
  if (!SOURCES.has(value)) fail('--source must be external, internal or automation');
  return value;
};

const normalizePriority = (priority) => {
  const value = String(priority ?? '').trim().toUpperCase();
  if (!value) return '';
  if (!PRIORITIES.has(value)) fail('--priority must be P0, P1, P2 or P3');
  return value;
};

const normalizeImpactModules = (value) => Array.from(new Set(String(value ?? '')
  .split(/[,，、;；]/)
  .map((entry) => entry.trim().replace(/^`|`$/g, '').trim())
  .filter(Boolean)));

const stripHtmlComments = (text) => String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');

const stripListMarker = (line) => line
  .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
  .replace(/^\s*>\s?/, '')
  .trim();

const isPlaceholder = (text) => {
  const lines = stripHtmlComments(text)
    .split(/\r?\n/)
    .map(stripListMarker)
    .map((line) => line.replace(/^\*\*|\*\*$/g, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return true;
  return lines.every((line) => (
    /^(?:待补充|待填写|待完善|待定|todo|tbd|to be determined|placeholder)(?:[:：].*)?$/i.test(line)
    || /^[（(\[【]?\s*(待补充|待填写|待完善|待定|todo|tbd)\s*[）)\]】]?[。.!！]?$/i.test(line)
  ));
};

const headingMatches = (title, alias) => (
  title === alias
  || title.startsWith(`${alias} `)
  || title.startsWith(`${alias}（`)
  || title.startsWith(`${alias}(`)
  || title.startsWith(`${alias}：`)
  || title.startsWith(`${alias}:`)
);

export const missingSections = ({ kind, source = 'external', description }) => {
  const lines = stripHtmlComments(description).replace(/\r\n?/g, '\n').split('\n');
  const headings = [];
  const buffers = new Map();
  let current = null;
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) {
      const title = (heading[1] ?? '').replace(/\s+#+\s*$/, '').trim();
      headings.push(title);
      current = title;
      if (!buffers.has(title)) buffers.set(title, []);
      continue;
    }
    if (current !== null) buffers.get(current).push(line);
  }
  return REQUIRED_SECTIONS[source][kind].filter((section) => {
    const aliases = SECTION_ALIASES[section] ?? [section];
    const filled = headings.some((heading) => aliases.some((alias) => (
      headingMatches(heading, alias) && !isPlaceholder((buffers.get(heading) ?? []).join('\n'))
    )));
    return !filled;
  });
};

export const buildBody = ({
  kind, targetBranch, body, source = 'external', priority = '', impactModules = [],
}) => {
  const headerLines = [`类型: ${kind}`, `目标分支: ${targetBranch ? `\`${targetBranch}\`` : '``'}`];
  if (source !== 'external') headerLines.push(`来源: ${source}`);
  if (priority) headerLines.push(`优先级: ${priority}`);
  if (impactModules.length > 0) headerLines.push(`影响模块: ${impactModules.join(', ')}`);
  const header = headerLines.join('\n');
  const content = String(body ?? '').trim();
  if (content) return `${header}\n\n${content}\n`;
  const skeleton = sectionsFor(kind, source).map((title) => `## ${title}\n`).join('\n');
  return `${header}\n\n${skeleton}`;
};

const request = async ({ api, token, path: requestPath, method, payload }) => {
  const response = await fetch(`${api}${requestPath}`, {
    method,
    headers: {
      'PRIVATE-TOKEN': token,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = data?.message
      ? (typeof data.message === 'string' ? data.message : JSON.stringify(data.message))
      : text.slice(0, 300);
    fail(`${method} ${requestPath} failed with ${response.status}: ${detail}`);
  }
  return data;
};

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  const kind = String(args.kind ?? '').trim();
  if (!KINDS.has(kind)) fail('--kind must be bug or feature');
  const source = normalizeSource(args.source);
  const priority = normalizePriority(args.priority);
  const impactModules = normalizeImpactModules(args.impactModules);
  const title = singleLine('--title', args.title);
  const targetBranch = validateTargetBranch(args.targetBranch);
  const project = String(args.project ?? '').trim();
  if (!project) fail('--project is required (group/repo or numeric id)');
  const instance = normalizeInstance(args.instance ?? process.env.GITLAB_URL);
  const labels = [...new Set(args.labels.map((label) => singleLine('--label', label)))];

  let body = '';
  if (args.bodyFile) {
    try {
      body = await readFile(args.bodyFile, 'utf8');
    } catch (error) {
      fail(`Cannot read --body-file: ${error?.message || error}`);
    }
  }
  const description = buildBody({ kind, targetBranch, body, source, priority, impactModules });
  const missing = missingSections({ kind, source, description });
  if (missing.length > 0) {
    fail(`Issue body is missing required sections: ${missing.join(', ')}. Fill them in --body-file; placeholders like 待补充 are rejected.`);
  }
  const projectPath = /^\d+$/.test(project) ? project : encodeURIComponent(project);
  const createPath = `/projects/${projectPath}/issues`;
  const createPayload = {
    title,
    description,
    ...(labels.length ? { labels: labels.join(',') } : {}),
  };

  if (args.dryRun) {
    process.stdout.write(`${JSON.stringify({
      instance,
      create: { method: 'POST', path: createPath, payload: createPayload },
      addAiReady: args.aiReady ? { method: 'PUT', path: `${createPath}/<iid>`, payload: { labels: [...new Set([...labels, 'ai-ready'])].join(',') } } : null,
    }, null, 2)}\n`);
    return;
  }

  const token = process.env.GITLAB_TOKEN;
  if (!token) fail('GITLAB_TOKEN is not set');
  const api = `${instance}/api/v4`;
  const issue = await request({ api, token, path: createPath, method: 'POST', payload: createPayload });
  if (!Number.isInteger(issue?.iid)) fail('GitLab did not return an issue iid');

  let aiReady = false;
  if (args.aiReady) {
    try {
      const current = await request({ api, token, path: `${createPath}/${issue.iid}`, method: 'GET' });
      const currentLabels = (Array.isArray(current?.labels) ? current.labels : [])
        .map((label) => (typeof label === 'string' ? label : label?.name))
        .filter((label) => typeof label === 'string' && label);
      const merged = [...new Set([...currentLabels, 'ai-ready'])];
      await request({
        api,
        token,
        path: `${createPath}/${issue.iid}`,
        method: 'PUT',
        payload: { labels: merged.join(',') },
      });
      aiReady = true;
    } catch {
      process.stderr.write(
        `issue #${issue.iid} was created but ai-ready could not be added; open ${issue.web_url} and add the label by hand\n`,
      );
      process.exit(2);
    }
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify({
      iid: issue.iid,
      web_url: issue.web_url,
      aiReady,
      labels: [...labels, ...(aiReady ? ['ai-ready'] : [])],
    })}\n`);
    return;
  }
  process.stdout.write(`created #${issue.iid} ${issue.web_url}${aiReady ? ' (ai-ready)' : ''}\n`);
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((error) => fail(`Unexpected failure: ${error?.message || error}`));
