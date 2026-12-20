export interface IssueSections {
  headings: string[];
  sections: Record<string, string>;
}

const HEADING_PATTERN = /^#{1,6}\s+(.+?)\s*$/;
const PLACEHOLDER_PATTERN = /^(?:待补充|待填写|待完善|待定|todo|tbd|to be determined|placeholder)(?:[:：].*)?$/i;
const WRAPPED_PLACEHOLDER_PATTERN = /^[（([【]?\s*(待补充|待填写|待完善|待定|todo|tbd)\s*[）)\]】]?[。.!！]?$/i;

export const stripHtmlComments = (text: string | null | undefined): string => (
  String(text ?? '').replace(/<!--[\s\S]*?-->/g, '')
);

export const stripListMarker = (line: string): string => line
  .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
  .replace(/^\s*>\s?/, '')
  .trim();

export const extractIssueSections = (description: string | null | undefined): IssueSections => {
  const lines = stripHtmlComments(description).replace(/\r\n?/g, '\n').split('\n');
  const headings: string[] = [];
  const buffers = new Map<string, string[]>();
  let current: string | null = null;
  for (const line of lines) {
    const heading = HEADING_PATTERN.exec(line);
    if (heading) {
      const title = (heading[1] ?? '').replace(/\s+#+\s*$/, '').trim();
      headings.push(title);
      current = title;
      if (!buffers.has(title)) buffers.set(title, []);
      continue;
    }
    if (current !== null) buffers.get(current)?.push(line);
  }
  const sections: Record<string, string> = {};
  for (const title of headings) {
    if (title in sections) continue;
    sections[title] = (buffers.get(title) ?? []).join('\n').trim();
  }
  return { headings, sections };
};

const headingMatches = (title: string, alias: string): boolean => (
  title === alias
  || title.startsWith(`${alias} `)
  || title.startsWith(`${alias}（`)
  || title.startsWith(`${alias}(`)
  || title.startsWith(`${alias}：`)
  || title.startsWith(`${alias}:`)
);

export const sectionText = (
  headings: string[],
  sections: Record<string, string>,
  aliases: readonly string[],
): string => {
  for (const alias of aliases) {
    for (const heading of headings) {
      if (!headingMatches(heading, alias)) continue;
      const value = sections[heading] ?? '';
      if (value.trim()) return value.trim();
    }
  }
  return '';
};

export const isPlaceholderContent = (text: string | null | undefined): boolean => {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(stripListMarker)
    .map((line) => line.replace(/^\*\*|\*\*$/g, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return true;
  return lines.every((line) => (
    PLACEHOLDER_PATTERN.test(line) || WRAPPED_PLACEHOLDER_PATTERN.test(line)
  ));
};

export const parseSectionItems = (text: string | null | undefined): string[] => {
  if (isPlaceholderContent(text)) return [];
  return String(text ?? '')
    .split(/\r?\n/)
    .map(stripListMarker)
    .filter(Boolean);
};

const ACCEPTANCE_ALIASES = ['验收标准', '期望结果'] as const;

export const parseAcceptanceSections = (description: string | null | undefined): string[] => {
  const { headings, sections } = extractIssueSections(description);
  for (const alias of ACCEPTANCE_ALIASES) {
    const text = sectionText(headings, sections, [alias]);
    const items = parseSectionItems(text);
    if (items.length > 0) return Array.from(new Set(items));
  }
  return [];
};
