export interface ParsedImage {
  url: string;
  width?: number;
  height?: number;
  alt?: string;
}

export interface ParsedVideo {
  url: string;
  type?: string;
  width?: number;
  height?: number;
}

export interface ParsedHtmlResult {
  title?: string;
  description?: string;
  siteName?: string;
  images: ParsedImage[];
  video?: ParsedVideo;
  ogType?: string;
  twitterCard?: string;
  themeColor?: string;
  publishedAt?: string;
  author?: string;
  favicon?: string;
  oembedUrl?: string;
}

export function clean(s: unknown, max?: number): string | undefined;
export function num(v: unknown): number | undefined;
export function abs(raw: unknown, base?: string): string | undefined;
export function parseHtml(html: string, baseUrl: string): ParsedHtmlResult;
