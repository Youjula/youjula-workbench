// HTML → 元数据。读取规则参照 Discord 文档：
// - key 取 name，没有则取 property；value 取 content，没有则取 value
// - 标题/描述/站点名：同名字段取文档里第一个非空值
// - theme-color / twitter:card：取最后一个
// - 图片的宽高/alt 附着在它上面最近的一个 image 标签
// yj-patch: link-card/parse.mjs:nativeDomParserNoCheerio
const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};
const ENTITY_RE = /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi;
const WS_RE = /\s/;
const LD_JSON_RE = /ld\+json/gi;
const WS_ONLY_RE = /^\s*$/;

// Tight-loop character classes via charCodeAt. ASCII is decided inline; non-ASCII code
// units fall back to the original `/\s/` test so scanner output stays byte-identical.
function isWs(code) {
  if (code < 128) return code === 32 || (code >= 9 && code <= 13);
  return WS_RE.test(String.fromCharCode(code));
}
const isAsciiAlpha = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
// [A-Za-z0-9:-]
const isTagNameCode = (code) => isAsciiAlpha(code) || (code >= 48 && code <= 58) || code === 45;
// [\s=/>]
const isAttrNameEnd = (code) => code === 61 || code === 47 || code === 62 || isWs(code);
// [\s>]
const isUnquotedValueEnd = (code) => code === 62 || isWs(code);

/** `</head` at `at` (just after `</`), not `</header>` etc. */
function isHeadCloseAt(html, at) {
  return (
    html.length >= at + 4 &&
    (html.charCodeAt(at) | 0x20) === 104 &&
    (html.charCodeAt(at + 1) | 0x20) === 101 &&
    (html.charCodeAt(at + 2) | 0x20) === 97 &&
    (html.charCodeAt(at + 3) | 0x20) === 100 &&
    !isTagNameCode(html.charCodeAt(at + 4))
  );
}

function hasLdJsonFrom(html, from) {
  LD_JSON_RE.lastIndex = from;
  const found = LD_JSON_RE.test(html);
  LD_JSON_RE.lastIndex = 0;
  return found;
}

function decodeHtmlEntities(str) {
  if (typeof str !== 'string' || !str.includes('&')) return str;
  return str.replace(ENTITY_RE, (full, dec, hex, named) => {
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      if (Number.isFinite(cp) && cp >= 1 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return '\uFFFD';
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      if (Number.isFinite(cp) && cp >= 1 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return '\uFFFD';
    }
    if (named !== undefined) {
      const hit = NAMED_ENTITIES[named.toLowerCase()];
      if (hit !== undefined) return hit;
    }
    return full;
  });
}

function findClosingTag(html, from, tagName) {
  const len = html.length;
  const tagLen = tagName.length;
  let pos = from;
  while (pos < len) {
    const idx = html.indexOf('</', pos);
    if (idx === -1) return { contentEnd: len, afterClose: len };
    const candStart = idx + 2;
    if (
      candStart + tagLen <= len &&
      html.slice(candStart, candStart + tagLen).toLowerCase() === tagName
    ) {
      const nextCode = html.charCodeAt(candStart + tagLen);
      if (nextCode === 62 || nextCode === 47 || (candStart + tagLen < len && isWs(nextCode))) {
        const gt = html.indexOf('>', candStart + tagLen);
        return {
          contentEnd: idx,
          afterClose: gt === -1 ? len : gt + 1,
        };
      }
    }
    pos = idx + 2;
  }
  return { contentEnd: len, afterClose: len };
}

function scanStartTag(html, from, collectAttrs) {
  const len = html.length;
  const attrs = collectAttrs ? Object.create(null) : null;
  let i = from;
  while (i < len) {
    while (i < len && isWs(html.charCodeAt(i))) i++;
    if (i >= len) return { tagEnd: len, attrs };
    const ch = html[i];
    if (ch === '>') return { tagEnd: i + 1, attrs };
    if (ch === '/') {
      if (html[i + 1] === '>') return { tagEnd: i + 2, attrs };
      i++;
      continue;
    }
    const nameStart = i;
    while (i < len && !isAttrNameEnd(html.charCodeAt(i))) i++;
    const attrName = collectAttrs ? html.slice(nameStart, i).toLowerCase() : '';
    while (i < len && isWs(html.charCodeAt(i))) i++;
    let attrVal = '';
    if (html[i] === '=') {
      i++;
      while (i < len && isWs(html.charCodeAt(i))) i++;
      const q = html[i];
      if (q === '"' || q === "'") {
        i++;
        const valStart = i;
        const closeQ = html.indexOf(q, i);
        if (closeQ === -1) {
          if (collectAttrs) attrVal = html.slice(valStart);
          i = len;
        } else {
          if (collectAttrs) attrVal = html.slice(valStart, closeQ);
          i = closeQ + 1;
        }
      } else {
        const valStart = i;
        while (i < len && !isUnquotedValueEnd(html.charCodeAt(i))) i++;
        if (collectAttrs) attrVal = html.slice(valStart, i);
      }
    }
    if (collectAttrs && attrName && !(attrName in attrs)) {
      attrs[attrName] = decodeHtmlEntities(attrVal);
    }
  }
  return { tagEnd: len, attrs };
}

function scanHtmlHeadSignals(html) {
  const metas = [];
  const ldJsonTexts = [];
  const links = [];
  let titleText;
  let oembedHref;
  let headChecked = false;

  const len = html.length;
  let i = 0;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;

    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4);
      i = commentEnd === -1 ? len : commentEnd + 3;
      continue;
    }

    const next = html[lt + 1];
    if (!next) break;

    if (next === '!') {
      if (html.startsWith('<![CDATA[', lt)) {
        const cdataEnd = html.indexOf(']]>', lt + 9);
        i = cdataEnd === -1 ? len : cdataEnd + 3;
      } else {
        const gt = html.indexOf('>', lt + 2);
        i = gt === -1 ? len : gt + 1;
      }
      continue;
    }

    if (next === '?') {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      continue;
    }

    if (next === '/') {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? len : gt + 1;
      // Head-first early exit, decided once at the first top-level `</head>`: when <head>
      // already produced metadata and nothing after it can add JSON-LD, skip the <body>.
      if (!headChecked && isHeadCloseAt(html, lt + 2)) {
        headChecked = true;
        // (An empty `<title></title>` is not metadata: keep scanning so body metas still count.)
        if ((metas.length > 0 || (titleText !== undefined && WS_ONLY_RE.test(titleText) === false)) && !hasLdJsonFrom(html, i)) break;
      }
      continue;
    }

    if (!isAsciiAlpha(html.charCodeAt(lt + 1))) {
      i = lt + 1;
      continue;
    }

    let nameEnd = lt + 2;
    while (nameEnd < len && isTagNameCode(html.charCodeAt(nameEnd))) nameEnd++;
    const tag = html.slice(lt + 1, nameEnd).toLowerCase();

    const collectAttrs = tag === 'meta' || tag === 'link' || tag === 'script';
    const { tagEnd, attrs } = scanStartTag(html, nameEnd, collectAttrs);
    i = tagEnd;

    if (tag === 'meta') {
      const key = (attrs.name || attrs.property || '').trim().toLowerCase();
      const val = attrs.content ?? attrs.value;
      if (key && val != null) metas.push([key, val.trim()]);
    } else if (tag === 'link') {
      const relRaw = attrs.rel;
      const href = attrs.href;
      if (relRaw != null) {
        const rel = relRaw.toLowerCase().split(/\s+/).filter(Boolean);
        if (href) links.push({ rel, href });
        if (
          oembedHref === undefined &&
          rel.includes('alternate') &&
          (attrs.type ?? '').trim().toLowerCase() === 'application/json+oembed' &&
          href != null
        ) {
          oembedHref = href;
        }
      }
    } else if (tag === 'script') {
      const { contentEnd, afterClose } = findClosingTag(html, tagEnd, 'script');
      i = afterClose;
      if ((attrs.type ?? '').trim().toLowerCase() === 'application/ld+json') {
        ldJsonTexts.push(html.slice(tagEnd, contentEnd));
      }
    } else if (tag === 'style' || tag === 'textarea') {
      const { afterClose } = findClosingTag(html, tagEnd, tag);
      i = afterClose;
    } else if (tag === 'title') {
      const { contentEnd, afterClose } = findClosingTag(html, tagEnd, 'title');
      i = afterClose;
      if (titleText === undefined) {
        titleText = decodeHtmlEntities(html.slice(tagEnd, contentEnd));
      }
    }
  }

  return { metas, ldJsonTexts, links, titleText, oembedHref };
}

function extractHtmlHeadSignals(html) {
  if (typeof html !== 'string' || !html) {
    return { metas: [], ldJsonTexts: [], links: [], titleText: undefined, oembedHref: undefined };
  }
  // Always the zero-DOM scanner: no multi-MB DOMParser tree on the UI main thread.
  return scanHtmlHeadSignals(html);
}

export const clean = (s, max) => {
  if (typeof s !== 'string') return undefined;
  const t = s.replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  return max && t.length > max ? t.slice(0, max - 1) + '…' : t;
};

export const num = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** 解析成绝对 http(s) URL；其余协议（javascript:、data: 等）一律丢弃 */
export function abs(raw, base) {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const u = new URL(raw.trim(), base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.href.length <= 2048 ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const isoDate = (v) => {
  if (typeof v !== 'string') return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

const THEME_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)(?:$|[?#])/i;

function flatten(x, out = []) {
  if (Array.isArray(x)) x.forEach((i) => flatten(i, out));
  else if (x && typeof x === 'object') {
    out.push(x);
    if (x['@graph']) flatten(x['@graph'], out);
  }
  return out;
}
const ldTypes = (o) => [].concat(o['@type'] ?? []).map(String);
const ldImage = (v) => {
  if (!v) return undefined;
  if (Array.isArray(v)) return ldImage(v[0]);
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return v.url ?? v.contentUrl;
  return undefined;
};
const ldName = (v) => {
  if (!v) return undefined;
  if (Array.isArray(v)) return ldName(v[0]);
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return v.name;
  return undefined;
};

export function parseHtml(html, baseUrl) {
  const { metas, ldJsonTexts, links, titleText, oembedHref } = extractHtmlHeadSignals(html);
  const first = (...keys) => metas.find(([k, v]) => keys.includes(k) && v)?.[1];
  const last = (...keys) => {
    for (let i = metas.length - 1; i >= 0; i--) {
      const [k, v] = metas[i];
      if (keys.includes(k) && v) return v;
    }
    return undefined;
  };

  // JSON-LD（兜底）
  const ld = [];
  for (const jsonText of ldJsonTexts) {
    try {
      flatten(JSON.parse(jsonText), ld);
    } catch {
      /* 忽略坏 JSON */
    }
  }
  const article = ld.find((o) => ldTypes(o).some((t) => /Article|Posting/.test(t)));
  const videoObj = ld.find((o) => ldTypes(o).includes('VideoObject'));
  const ldPrimary = article ?? videoObj;

  // 图片
  const IMG_KEYS = new Set(['og:image', 'og:image:url', 'og:image:secure_url', 'twitter:image', 'twitter:image:src']);
  const DIM_KEYS = {
    'og:image:width': 'width',
    'og:image:height': 'height',
    'twitter:image:width': 'width',
    'twitter:image:height': 'height',
    'og:image:alt': 'alt',
    'twitter:image:alt': 'alt',
  };
  const found = [];
  let cur = null;
  for (const [k, v] of metas) {
    if (IMG_KEYS.has(k)) {
      const url = abs(v, baseUrl);
      if (!url) {
        cur = null;
        continue;
      }
      cur = found.find((i) => i.url === url);
      if (!cur) {
        cur = { url, group: k.startsWith('twitter') ? 'twitter' : 'og' };
        found.push(cur);
      }
    } else if (DIM_KEYS[k] && cur) {
      const f = DIM_KEYS[k];
      cur[f] = f === 'alt' ? clean(v, 500) : num(v);
    }
  }
  let picked = found.filter((i) => i.group === 'og');
  if (!picked.length) picked = found.filter((i) => i.group === 'twitter');
  let images = picked.slice(0, 4).map(({ group, ...rest }) => rest);
  if (!images.length) {
    const u = abs(ldImage(ldPrimary?.image) ?? ldImage(videoObj?.thumbnailUrl), baseUrl);
    if (u) images = [{ url: u }];
  }

  // 视频：必须是直接的视频文件（与 Discord 一致）
  let video;
  const videoUrl = abs(first('og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream'), baseUrl);
  if (videoUrl) {
    const type = first('og:video:type', 'twitter:player:stream:content_type')?.toLowerCase();
    if ((type && VIDEO_TYPES.has(type)) || (!type && VIDEO_EXT.test(videoUrl))) {
      video = {
        url: videoUrl,
        type,
        width: num(first('og:video:width', 'twitter:player:width', 'og:width')),
        height: num(first('og:video:height', 'twitter:player:height', 'og:height')),
      };
    }
  }

  // favicon
  const icon =
    links.find((l) => l.rel.includes('icon') && !l.rel.includes('mask-icon')) ??
    links.find((l) => l.rel.includes('apple-touch-icon'));

  const themeRaw = last('theme-color');

  return {
    title: clean(first('og:title', 'twitter:title'), 300) ?? clean(titleText, 300) ?? clean(ldPrimary?.headline ?? videoObj?.name, 300),
    description: clean(first('og:description', 'twitter:description'), 600) ?? clean(first('description'), 600) ?? clean(ldPrimary?.description, 600),
    siteName: clean(first('og:site_name'), 100),
    images,
    video,
    ogType: first('og:type'),
    twitterCard: last('twitter:card')?.toLowerCase(),
    themeColor: themeRaw && THEME_RE.test(themeRaw) ? themeRaw : undefined,
    publishedAt: isoDate(first('og:pubdate', 'pubdate', 'iso-8601-publish-date', 'article:published_time') ?? ldPrimary?.datePublished ?? videoObj?.uploadDate),
    author: clean(first('author') ?? ldName(article?.author), 100),
    favicon: abs(icon?.href ?? '/favicon.ico', baseUrl),
    oembedUrl: abs(oembedHref, baseUrl),
  };
}
