/**
 * Unified Markdown Compatibility Preprocessor for Xiaohulu
 * (Covers: 自由问 streaming & final answers, 公众号阅读器, 微信群聊日报, 活卡片).
 *
 * Solves real-world Chinese / WeChat OA / DeepSeek GFM rendering glitches that break
 * standard `react-markdown` + `remark-gfm` + `remark-breaks`:
 *   1. CJK punctuation flanking around `**bold**` (e.g. `测试**「反重力」**很好用` -> CommonMark fails without space).
 *   2. Missing blank line before GFM tables (`| a | b |`) which causes raw pipe text under `remark-breaks`.
 *   3. Raw `<br>` / `<br/>` tags & stray HTML entities (`&nbsp;`, `&amp;`, `&quot;`, `&#39;`, `&mdash;`).
 *   4. Missing space after `##标题` / `>引用`, plus WeChat unicode bullets (`•`, `●`, `▪`) and `1、` lists.
 *   5. Unclosed fenced code blocks during live SSE streaming.
 *   6. WeChat 1px/SVG lazy-load placeholder images (`data:image/svg+xml...`).
 *   7. Never touches content inside fenced code blocks or inline code spans.
 */

const CJK_OR_PUNCT_EDGE = /[\u3000-\u303F\uFF00-\uFFEF“”‘’「」『』【】（）《》〈〉—…·!?,.:;"'()\[\]{}<>]/;

function decodeCommonEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…')
    .replace(/&ldquo;/gi, '“')
    .replace(/&rdquo;/gi, '”')
    .replace(/&lsquo;/gi, '‘')
    .replace(/&rsquo;/gi, '’');
}

/** Fix CommonMark flanking bugs for `**...**` on non-code segments of a single line. */
function fixBoldFlankingInPlainSegment(seg: string): string {
  // 1. Remove accidental inner spaces like `** 标题 **` -> `**标题**`
  let s = seg.replace(/\*\*[ \t]+([^\s*][^*\n]*?[^\s*]|[^\s*])[ \t]+\*\*/g, '**$1**');

  // 2. Use non-consuming index inspection so consecutive bold spans (`**「A」**和**（B）**`) are BOTH fixed!
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, (boldToken, inner: string, offset: number, fullStr: string) => {
    const prev = offset > 0 ? fullStr[offset - 1]! : '';
    const next = offset + boldToken.length < fullStr.length ? fullStr[offset + boldToken.length]! : '';
    const firstChar = inner[0] ?? '';
    const lastChar = inner[inner.length - 1] ?? '';
    const startsPunct = CJK_OR_PUNCT_EDGE.test(firstChar);
    const endsPunct = CJK_OR_PUNCT_EDGE.test(lastChar);
    const needLeftSpace = Boolean(prev && !/[\s*]/.test(prev) && startsPunct && !CJK_OR_PUNCT_EDGE.test(prev));
    const needRightSpace = Boolean(next && !/[\s*]/.test(next) && endsPunct && !CJK_OR_PUNCT_EDGE.test(next));
    if (!needLeftSpace && !needRightSpace) return boldToken;
    return `${needLeftSpace ? ' ' : ''}${boldToken}${needRightSpace ? ' ' : ''}`;
  });

  return s;
}

/** Apply inline normalizations to a line while preserving `` `inline code` `` verbatim. */
function normalizeInlineLine(line: string): string {
  const parts = line.split(/(`+[^`\n]*?`+)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // inline code span — keep untouched
      let p = decodeCommonEntities(part);
      // Drop WeChat lazy-load inline SVG placeholder images
      p = p.replace(/!\[[^\]]*\]\(data:image\/svg\+xml[^)]*\)/gi, '');
      p = fixBoldFlankingInPlainSegment(p);
      return p;
    })
    .join('');
}

function isTableSeparatorLine(line: string): boolean {
  const t = line.trim();
  if (!t.includes('|') || !t.includes('-')) return false;
  return /^\|?[\s:|-]+\|?$/.test(t) && /-{2,}/.test(t);
}

function isTableRowLine(line: string): boolean {
  const t = line.trim();
  return t.includes('|') && (t.startsWith('|') || t.endsWith('|') || t.split('|').length >= 3);
}

export function normalizeMarkdownForRender(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  const lines = text.split('\n');
  const out: string[] = [];
  let inFence = false;
  let fenceChar = '`';
  let fenceLen = 3;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();

    // Track fenced code blocks (``` or ~~~)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const ch = marker[0]!;
      if (!inFence) {
        // Ensure blank line before opening code fence for clean block separation
        if (out.length > 0 && out[out.length - 1]!.trim() !== '') {
          out.push('');
        }
        inFence = true;
        fenceChar = ch;
        fenceLen = marker.length;
        out.push(rawLine);
        continue;
      } else if (ch === fenceChar && marker.length >= fenceLen && !fenceMatch[2]!.trim()) {
        inFence = false;
        out.push(rawLine);
        continue;
      }
    }

    if (inFence) {
      out.push(rawLine);
      continue;
    }

    // Handle Markdown table rows carefully:
    // 1) Guarantee a blank line before the table header row so remark-gfm always recognizes it
    // 2) Convert `<br>` inside table cells into ` / ` instead of breaking the row
    const nextLine = lines[i + 1] ?? '';
    const isTableHeaderStart = isTableRowLine(rawLine) && isTableSeparatorLine(nextLine);
    if (isTableHeaderStart && out.length > 0 && out[out.length - 1]!.trim() !== '') {
      out.push('');
    }

    if (isTableRowLine(rawLine) && (isTableHeaderStart || isTableSeparatorLine(rawLine) || (out.length > 0 && isTableRowLine(out[out.length - 1]!)))) {
      const tableLine = rawLine.replace(/<br\s*\/?>/gi, ' / ');
      out.push(normalizeInlineLine(tableLine));
      continue;
    }

    // Outside tables: convert raw HTML `<br>` / `<br/>` into genuine newlines
    const brExpanded = rawLine.replace(/<br\s*\/?>/gi, '\n').split('\n');
    for (let segIdx = 0; segIdx < brExpanded.length; segIdx++) {
      let line = brExpanded[segIdx]!;

      // Normalize ATX headings missing space (`##标题` -> `## 标题`)
      line = line.replace(/^(\s*#{1,6})([^\s#])/, '$1 $2');
      // Normalize blockquotes missing space (`>重点` -> `> 重点`)
      line = line.replace(/^(\s*>)([^\s>])/, '$1 $2');
      // Normalize WeChat unicode bullets (`• xxx` / `● xxx` / `▪ xxx`) into standard Markdown lists
      line = line.replace(/^(\s*)[•●▪▫◆◇]\s+/, '$1- ');
      // Normalize Chinese ordered list markers (`1、xxx` / `2．xxx`) into standard `1. xxx`
      line = line.replace(/^(\s*\d{1,2})[、．]\s*/, '$1. ');

      // Ensure blank line before ATX heading so previous paragraph doesn't glue into it
      if (/^\s*#{1,6}\s/.test(line) && out.length > 0 && out[out.length - 1]!.trim() !== '') {
        out.push('');
      }

      out.push(normalizeInlineLine(line));
    }
  }

  // If streaming stopped mid-code-block, close the fence temporarily so AST renders cleanly
  if (inFence) {
    out.push(fenceChar.repeat(fenceLen));
  }

  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Strip a leading `# Title` + meta header (`**公众号**...` + `---`) when the OA reader header
 * already renders the title/account/date right above the article body (avoids duplicate header).
 */
export function stripDuplicateArticleHeader(markdown: string, title?: string): string {
  if (!markdown) return '';
  const cleanTitle = (title || '').trim();
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i]!.trim()) i++;

  // If first non-empty line is `# <same title>`
  const h1 = lines[i]?.trim().match(/^#\s+(.+)$/);
  if (h1 && cleanTitle && h1[1]!.trim().replace(/\s+/g, '') === cleanTitle.replace(/\s+/g, '')) {
    i++;
    while (i < lines.length && !lines[i]!.trim()) i++;
    // Optionally skip compact meta lines (`**公众号**...`, `**原文**...`, `公众号:...`, `---`) right below H1
    let metaLines = 0;
    while (i < lines.length && metaLines < 5) {
      const t = lines[i]!.trim();
      if (!t) {
        i++;
        continue;
      }
      if (/^(?:\*\*)?(?:公众号|发布|发布时间|作者|原文|来源)(?:\*\*)?[：:]/.test(t) || /^---+$/.test(t)) {
        i++;
        metaLines++;
        continue;
      }
      break;
    }
    return lines.slice(i).join('\n').trim();
  }
  return markdown;
}

/** Strip Markdown syntax cleanly for 1-line collapsed previews (fixes `*...**` regex bug). */
export function markdownToPlainOneLine(md: string, maxLen = 52): string {
  if (!md) return '';
  const lines = md
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n');

  const first = lines
    .map((l) =>
      decodeCommonEntities(l)
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/__([^_\n]+)__/g, '$1')
        .replace(/~~([^~\n]+)~~/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1')
        .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
        .replace(/^(?:[-•●>]\s*|\*\s+|\d+[.、]\s*)/, '')
        .replace(/\*([^*\n]+)\*/g, '$1')
        .replace(/<br\s*\/?>/gi, ' ')
        .trim(),
    )
    .find((l) => l.length >= 6 && !l.startsWith('|') && !/^---+$/.test(l));

  if (!first) return '';
  const sent = first.split(/[。！？]/)[0]?.trim() || first;
  return sent.length > maxLen ? `${sent.slice(0, maxLen - 2)}…` : sent;
}
