export interface BibEntry {
  key: string;
  type: string;
  title: string;
  author: string;
  year: string;
  journal?: string;
  booktitle?: string;
}

function normalizeBibWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function readDelimitedValue(
  src: string,
  startIdx: number,
  openChar: string,
  closeChar: string,
): { value: string; nextIdx: number } {
  let i = startIdx + 1;
  let depth = 1;
  const len = src.length;

  while (i < len && depth > 0) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (openChar === '"' && closeChar === '"') {
      if (ch === '{') depth++;
      else if (ch === '}' && depth > 1) depth--;
      else if (ch === '"' && depth === 1) {
        depth = 0;
        break;
      }
    } else {
      if (ch === openChar) depth++;
      else if (ch === closeChar) {
        depth--;
        if (depth === 0) break;
      }
    }
    i++;
  }

  return {
    value: src.slice(startIdx + 1, i),
    nextIdx: i < len ? i + 1 : len,
  };
}

function skipWhitespaceAndComments(src: string, idx: number): number {
  let i = idx;
  const len = src.length;
  while (i < len) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++;
    } else if (ch === '%') {
      while (i < len && src[i] !== '\n') i++;
    } else {
      break;
    }
  }
  return i;
}

function readFieldValue(
  src: string,
  startIdx: number,
  macros: Map<string, string>,
): { value: string; nextIdx: number } {
  let i = skipWhitespaceAndComments(src, startIdx);
  const parts: string[] = [];
  const len = src.length;

  while (i < len) {
    i = skipWhitespaceAndComments(src, i);
    const ch = src[i];
    if (ch === '{') {
      const res = readDelimitedValue(src, i, '{', '}');
      parts.push(res.value);
      i = res.nextIdx;
    } else if (ch === '"') {
      const res = readDelimitedValue(src, i, '"', '"');
      parts.push(res.value);
      i = res.nextIdx;
    } else {
      const tokenStart = i;
      while (i < len && /[a-zA-Z0-9_:-]/.test(src[i])) i++;
      const bare = src.slice(tokenStart, i);
      if (bare) {
        parts.push(macros.get(bare.toLowerCase()) ?? bare);
      }
    }

    i = skipWhitespaceAndComments(src, i);
    if (i < len && src[i] === '#') {
      i++;
      continue;
    }
    break;
  }

  return { value: parts.join(''), nextIdx: i };
}

function parseFieldsBlock(
  body: string,
  macros: Map<string, string>,
): Record<string, string> {
  const fields: Record<string, string> = {};
  let i = 0;
  const len = body.length;

  while (i < len) {
    i = skipWhitespaceAndComments(body, i);
    while (i < len && body[i] === ',') {
      i = skipWhitespaceAndComments(body, i + 1);
    }
    if (i >= len) break;

    const nameStart = i;
    while (i < len && /[a-zA-Z0-9_-]/.test(body[i])) i++;
    const fieldName = body.slice(nameStart, i).toLowerCase();
    i = skipWhitespaceAndComments(body, i);

    if (!fieldName || i >= len || body[i] !== '=') {
      while (i < len && body[i] !== ',') i++;
      continue;
    }

    const { value, nextIdx } = readFieldValue(body, i + 1, macros);
    fields[fieldName] = normalizeBibWhitespace(value);
    i = nextIdx;
  }

  return fields;
}

/**
 * Brace-depth-aware BibTeX parser.
 * Handles nested `{...}` inside titles/authors, multi-line fields, `#` concatenation,
 * `@string` macros, and ignores `@comment` / `@preamble` blocks.
 */
export function parseBibtex(bibContent: string): BibEntry[] {
  if (!bibContent) return [];

  const entries: BibEntry[] = [];
  const macros = new Map<string, string>();
  const len = bibContent.length;
  let i = 0;

  while (i < len) {
    const atIdx = bibContent.indexOf('@', i);
    if (atIdx === -1) break;

    let cursor = atIdx + 1;
    while (cursor < len && /[a-zA-Z]/.test(bibContent[cursor])) cursor++;
    const type = bibContent.slice(atIdx + 1, cursor).toLowerCase();
    cursor = skipWhitespaceAndComments(bibContent, cursor);

    if (!type || cursor >= len || (bibContent[cursor] !== '{' && bibContent[cursor] !== '(')) {
      i = atIdx + 1;
      continue;
    }

    const openChar = bibContent[cursor];
    const closeChar = openChar === '{' ? '}' : ')';
    const { value: rawInner, nextIdx } = readDelimitedValue(
      bibContent,
      cursor,
      openChar,
      closeChar,
    );
    i = nextIdx;

    if (type === 'comment' || type === 'preamble') {
      continue;
    }

    if (type === 'string') {
      const parsedMacros = parseFieldsBlock(rawInner, macros);
      for (const [k, v] of Object.entries(parsedMacros)) {
        macros.set(k, v);
      }
      continue;
    }

    const commaIdx = rawInner.indexOf(',');
    if (commaIdx === -1) continue;

    const key = rawInner.slice(0, commaIdx).trim();
    if (!key) continue;

    const body = rawInner.slice(commaIdx + 1);
    const fields = parseFieldsBlock(body, macros);

    entries.push({
      key,
      type,
      title: fields.title || 'Untitled Paper',
      author: fields.author || 'Unknown Author',
      year: fields.year || 'n.d.',
      journal: fields.journal || undefined,
      booktitle: fields.booktitle || undefined,
    });
  }

  return entries;
}
