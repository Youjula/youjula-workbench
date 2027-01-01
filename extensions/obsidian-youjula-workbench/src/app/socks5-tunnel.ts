import { disposeTransport } from "./desktop-runtime.ts";
import { uiText } from "../shared/index.ts";
import {
  isIpHostname,
  type NodeClientRequestBase,
  type NodeDuplexSocketLike,
  type NodeIncomingMessage,
  type NodeHttpRequestOpts,
  type NodeHttpTransportLike,
} from "./http-proxy.ts";

interface SocketEvents {
  error: [Error];
  connect: [];
  data: [Uint8Array];
  close: [];
  end: [];
}

export interface NodeNetSocketLike extends NodeDuplexSocketLike {
  on<K extends keyof SocketEvents>(event: K, listener: (...args: SocketEvents[K]) => void): this;
  removeListener?<K extends keyof SocketEvents>(event: K, listener: (...args: SocketEvents[K]) => void): this;
  off?<K extends keyof SocketEvents>(event: K, listener: (...args: SocketEvents[K]) => void): this;
  write(data: Uint8Array): boolean;
}

export type NodeNetConnectLike = (options: {
  host: string;
  port: number;
}) => NodeNetSocketLike;

const textEncoder = new TextEncoder();

export function parseSocks5Authority(
  rawProxy: string,
): { host: string; port: number } | null {
  const m = /^SOCKS5\s+(.+)$/i.exec(rawProxy.trim());
  if (!m) return null;
  const auth = m[1].trim();
  if (!auth || /[\s/\\]/.test(auth)) return null;
  let host = "";
  let portStr = "";
  if (auth.startsWith("[")) {
    const close = auth.indexOf("]");
    if (close <= 1 || auth[close + 1] !== ":") return null;
    host = auth.slice(1, close);
    portStr = auth.slice(close + 2);
  } else {
    const colon = auth.lastIndexOf(":");
    if (colon <= 0) return null;
    host = auth.slice(0, colon);
    portStr = auth.slice(colon + 1);
    if (host.includes(":")) return null;
  }
  if (!host || !/^\d{1,5}$/.test(portStr)) return null;
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

function buildSocks5ConnectPacket(targetHost: string, targetPort: number): Uint8Array {
  const hostBytes = textEncoder.encode(targetHost);
  if (hostBytes.byteLength === 0 || hostBytes.byteLength > 255) {
    throw Error(uiText("SOCKS5 目标主机名长度超出限制"));
  }
  const pkt = new Uint8Array(7 + hostBytes.byteLength);
  pkt[0] = 0x05;
  pkt[1] = 0x01;
  pkt[2] = 0x00;
  pkt[3] = 0x03;
  pkt[4] = hostBytes.byteLength;
  pkt.set(hostBytes, 5);
  pkt[5 + hostBytes.byteLength] = (targetPort >> 8) & 0xff;
  pkt[6 + hostBytes.byteLength] = targetPort & 0xff;
  return pkt;
}

function socks5ReplyLength(buf: Uint8Array): number {
  if (buf.byteLength < 4) return -1;
  const atyp = buf[3];
  if (atyp === 0x01) return 10;
  if (atyp === 0x04) return 22;
  if (atyp === 0x03) {
    if (buf.byteLength < 5) return -1;
    return 7 + buf[4];
  }
  return -2;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.byteLength === 0) return b;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

export function canUseSocks5Proxy(
  rawProxy: string,
  netConnect: NodeNetConnectLike | undefined,
): boolean {
  return parseSocks5Authority(rawProxy) !== null && typeof netConnect === "function";
}

export function openSocks5HttpRequest(params: {
  targetUrl: string;
  headers: Record<string, string>;
  proxy: { host: string; port: number };
  netConnect: NodeNetConnectLike;
  http: NodeHttpTransportLike;
  https: NodeHttpTransportLike;
  isSettled: () => boolean;
  onResponse: (res: NodeIncomingMessage) => void;
  onFail: (err: Error) => void;
  onCleanupHandle: (destroyAll: () => void) => void;
}): void {
  const parsed = new URL(params.targetUrl);
  const isHttps = parsed.protocol === "https:";
  const hostOnly = parsed.hostname.replace(/^\[|\]$/g, "");
  const targetPort = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
  let connectBytes: Uint8Array;
  try {
    connectBytes = buildSocks5ConnectPacket(hostOnly, targetPort);
  } catch (err) {
    params.onFail(err instanceof Error ? err : Error(String(err)));
    return;
  }

  let req: NodeClientRequestBase | null = null;
  const socket = params.netConnect({ host: params.proxy.host, port: params.proxy.port });
  params.onCleanupHandle(() => {
    disposeTransport(req);
    disposeTransport(socket);
  });

  let stage: "greeting" | "connect" | "done" = "greeting";
  let buf: Uint8Array = new Uint8Array(0);

  const detach = () => {
    const rm = socket.off?.bind(socket) ?? socket.removeListener?.bind(socket);
    rm?.("connect", onConnect);
    rm?.("data", onData);
    rm?.("close", onPrematureEnd);
    rm?.("end", onPrematureEnd);
  };
  const abortHandshake = (err: Error) => {
    if (stage === "done") return;
    stage = "done";
    detach();
    params.onFail(err);
  };
  const onConnect = () => {
    if (params.isSettled()) return abortHandshake(Error(uiText("请求已取消")));
    socket.write(new Uint8Array([0x05, 0x01, 0x00]));
  };
  const onPrematureEnd = () => abortHandshake(Error(uiText("SOCKS5 代理连接意外中断")));
  const onData = (chunk: Uint8Array) => {
    if (stage === "done" || params.isSettled()) return;
    buf = concatBytes(buf, chunk);
    if (stage === "greeting") {
      if (buf.byteLength < 2) return;
      if (buf[0] !== 0x05 || buf[1] !== 0x00) {
        return abortHandshake(Error(uiText("SOCKS5 认证握手失败 (method={})", buf[1])));
      }
      buf = buf.subarray(2);
      stage = "connect";
      socket.write(connectBytes);
      if (buf.byteLength === 0) return;
    }
    const need = socks5ReplyLength(buf);
    if (need === -2) return abortHandshake(Error(uiText("SOCKS5 响应地址类型非法")));
    if (need < 0 || buf.byteLength < need) return;
    if (buf[0] !== 0x05 || buf[1] !== 0x00) {
      return abortHandshake(Error(uiText("SOCKS5 代理隧道连接失败 (code={})", buf[1])));
    }
    const leftover = buf.subarray(need);
    stage = "done";
    detach();
    if (leftover.byteLength > 0 && socket.unshift) socket.unshift(leftover);
    const servername = isHttps && !isIpHostname(hostOnly) ? hostOnly : undefined;
    const singleSocketAgent = {
      addRequest(clientReq: { onSocket?: (s: NodeDuplexSocketLike) => void }) {
        clientReq.onSocket?.(socket);
      },
    };
    const reqOpts: Omit<NodeHttpRequestOpts, "agent"> & { agent: boolean | object } = {
      host: hostOnly,
      port: targetPort,
      path: `${parsed.pathname}${parsed.search}` || "/",
      method: "GET",
      headers: { Host: parsed.host, ...params.headers, Connection: "close" },
      ...(isHttps
        ? { agent: false, socket, ...(servername ? { servername } : {}), rejectUnauthorized: true }
        : { agent: singleSocketAgent }),
    };
    req = (isHttps ? params.https : params.http).request(reqOpts, params.onResponse);
    req.on("error", params.onFail);
    req.end();
  };

  socket.on("error", params.onFail);
  socket.on("connect", onConnect);
  socket.on("data", onData);
  socket.on("close", onPrematureEnd);
  socket.on("end", onPrematureEnd);
}
