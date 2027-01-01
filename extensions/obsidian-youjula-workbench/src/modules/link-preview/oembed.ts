import { runtimeTimers } from "../../shared/index.ts";
import {
  abs,
  clean,
  num,
} from "../../core/link-card.ts";

export interface OembedProvider {
  name: string;
  hosts: readonly string[];
  endpoint: string;
}

export interface SanitizedOembed {
  type?: "video" | "photo" | "rich" | "link";
  title?: string;
  authorName?: string;
  authorUrl?: string;
  providerName?: string;
  thumbnail?: {
    url: string;
    width?: number;
    height?: number;
  };
  text?: string;
}

export const PROVIDERS: readonly OembedProvider[] = [
  {
    name: "YouTube",
    hosts: [
      "youtube.com",
      "www.youtube.com",
      "m.youtube.com",
      "music.youtube.com",
      "youtu.be",
    ],
    endpoint: "https://www.youtube.com/oembed?format=json&url=",
  },
  {
    name: "Vimeo",
    hosts: ["vimeo.com", "www.vimeo.com", "player.vimeo.com"],
    endpoint: "https://vimeo.com/api/oembed.json?url=",
  },
  {
    name: "Spotify",
    hosts: ["open.spotify.com"],
    endpoint: "https://open.spotify.com/oembed?url=",
  },
  {
    name: "SoundCloud",
    hosts: ["soundcloud.com", "www.soundcloud.com", "on.soundcloud.com"],
    endpoint: "https://soundcloud.com/oembed?format=json&url=",
  },
  {
    name: "X",
    hosts: [
      "x.com",
      "www.x.com",
      "twitter.com",
      "www.twitter.com",
      "mobile.twitter.com",
    ],
    endpoint: "https://publish.twitter.com/oembed?omit_script=1&url=",
  },
  {
    name: "TikTok",
    hosts: ["tiktok.com", "www.tiktok.com", "vm.tiktok.com"],
    endpoint: "https://www.tiktok.com/oembed?url=",
  },
];

export function matchProvider(u: URL): OembedProvider | undefined {
  const host = u.hostname.toLowerCase();
  return PROVIDERS.find((p) => p.hosts.includes(host));
}

function extractQuoteText(html: unknown): string | undefined {
  if (typeof html !== "string" || !/<blockquote/i.test(html)) return undefined;
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return clean(stripped, 600);
}

export function sanitizeOembed(raw: unknown): SanitizedOembed {
  if (!raw || typeof raw !== "object") {
    throw Error("Invalid oEmbed response");
  }
  const j = raw as Record<string, unknown>;
  const thumbUrl = abs(j.thumbnail_url);
  const type =
    typeof j.type === "string" &&
    ["video", "photo", "rich", "link"].includes(j.type)
      ? (j.type as SanitizedOembed["type"])
      : undefined;
  return {
    type,
    title: clean(j.title, 300),
    authorName: clean(j.author_name, 100),
    authorUrl: abs(j.author_url),
    providerName: clean(j.provider_name, 100),
    thumbnail: thumbUrl
      ? {
          url: thumbUrl,
          width: num(j.thumbnail_width),
          height: num(j.thumbnail_height),
        }
      : undefined,
    text: extractQuoteText(j.html),
  };
}

/** oEmbed already carries a card identity (title/text + thumbnail; X cards need no thumbnail). */
export function isUsableOembed(
  oe: SanitizedOembed | null | undefined,
  provider: OembedProvider | undefined,
): oe is SanitizedOembed {
  return Boolean(
    oe &&
      provider &&
      Boolean(oe.title || oe.text) &&
      (Boolean(oe.thumbnail?.url) || provider.name === "X"),
  );
}

export const OEMBED_PAGE_GRACE_MS = 150;

type Settled<T> = { status: "fulfilled"; value: T } | { status: "rejected"; reason: unknown };

export interface PageOembedOutcome<P> {
  /** `null` only when the page fetch was cut short after a usable oEmbed arrived. */
  page: Settled<P> | null;
  oe: SanitizedOembed | null;
}

const settle = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then(
    (value) => ({ status: "fulfilled" as const, value }),
    (reason: unknown) => ({ status: "rejected" as const, reason }),
  );

/** Resolves after `ms`, or as soon as `signal` aborts; `cancel()` resolves early and releases the timer. */
function abortAwareGrace(ms: number, signal?: AbortSignal): { done: Promise<void>; cancel: () => void } {
  let cancel = () => {};
  const done = new Promise<void>((resolve) => {
    const finish = () => {
      runtimeTimers.clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = runtimeTimers.setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
    if (signal?.aborted) finish();
    cancel = finish;
  });
  return { done, cancel };
}

/**
 * oEmbed fast path. For a known provider the page and oEmbed requests start in parallel
 * (page on a child controller linked to `signal`). Once oEmbed already yields a usable
 * identity the page only gets `graceMs` to finish (a fast `<head>` can still add a
 * description); otherwise it is aborted so the caller never waits for a multi-MB body.
 * Without a usable oEmbed the full page result is awaited exactly as before.
 * Never leaves an unhandled rejection: abort errors on the cut page are swallowed, while
 * any page rejection observed before the abort (e.g. `UnsafeUrlError`) is returned.
 */
export async function fetchPageWithOembed<P>(params: {
  provider: OembedProvider | undefined;
  signal?: AbortSignal;
  fetchPage: (signal?: AbortSignal) => Promise<P>;
  fetchOembed: (signal?: AbortSignal) => Promise<SanitizedOembed | null>;
  graceMs?: number;
}): Promise<PageOembedOutcome<P>> {
  const { provider, signal } = params;
  if (!provider) return { page: await settle(params.fetchPage(signal)), oe: null };
  const pageController = new AbortController();
  const forwardAbort = () => pageController.abort();
  if (signal?.aborted) pageController.abort();
  else signal?.addEventListener("abort", forwardAbort, { once: true });
  try {
    const pageSettled = settle(params.fetchPage(pageController.signal));
    const oe = await params.fetchOembed(signal).catch(() => null);
    if (!isUsableOembed(oe, provider)) return { page: await pageSettled, oe };
    const grace = abortAwareGrace(params.graceMs ?? OEMBED_PAGE_GRACE_MS, signal);
    const early = await Promise.race([pageSettled, grace.done.then(() => null)]);
    grace.cancel();
    if (early) return { page: early, oe };
    pageController.abort(); // the settled wrapper swallows the resulting abort rejection
    return { page: null, oe };
  } finally {
    signal?.removeEventListener("abort", forwardAbort);
  }
}
