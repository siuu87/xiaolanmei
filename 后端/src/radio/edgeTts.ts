import crypto from 'node:crypto';
import https from 'node:https';
import type { Socket } from 'node:net';

/**
 * Edge TTS（微软 Edge 朗读在线语音）纯 Node 实现 —— 2026-12-20 M24。
 *
 * 线上 VPS 是 Linux（无 Windows SAPI、无 ffmpeg/espeak），Google/百度/有道的 TTS 出口不可达，
 * 但 speech.platform.bing.com 可达；所以这里不依赖 Python edge-tts，也不依赖任何 npm 包：
 *   1. Sec-MS-GEC v2 token：移植 edge-tts 7.4.2 的 drm.py（时间戳取整到 300s → 魔改 SHA-256 + CS64）；
 *   2. 用 node:https 手写 RFC6455 最小 WebSocket 客户端（要自定义握手头 + 强制 IPv4：本机 IPv6 直连 bing 会 reset）；
 *   3. 协议：speech.config（text 帧）+ ssml（text 帧）→ 服务端回 binary 音频帧（48kbps/24kHz mono mp3，帧头
 *      [2 字节大端 header 长度][header 文本][mp3 数据]）→ Path:turn.end 结束；
 *   4. 长文本按 ~3.6KB（转义后字节数）分块，每块一条独立连接，mp3 字节顺序拼接（CBR 48kbps 帧拼接可播）。
 *
 * 返回 mp3（不转 wav：VPS 没有 ffmpeg；前端 <audio> 原生可播 mp3，/radio/files、/sleep-audio/files 都已支持 mp3）。
 */

export const EDGE_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
export const EDGE_SEC_MS_GEC_VERSION = '2-143.0.3650.75';
export const EDGE_HOST = 'speech.platform.bing.com';
/** Edge 线上默认音色（zh-CN-XiaoxiaoNeural），可用 RADIO_TTS_EDGE_VOICE 覆盖。 */
export const EDGE_DEFAULT_VOICE = 'zh-CN-XiaoxiaoNeural';
const EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const EDGE_OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';

/* ------------------------------ Sec-MS-GEC v2 ------------------------------ */

const U32 = 0xffffffffn;
const SHA_INITIAL = [
  0x6a09e667n, 0xbb67ae85n, 0x3c6ef372n, 0xa54ff53an, 0x510e527fn, 0x9b05688cn, 0x1f83d9abn, 0x5be0cd19n,
];
const SHA_STATE = [
  0xfd9fbea2n, 0x91243ce7n, 0xbe499094n, 0xcd2e1e0an, 0x6c006f49n, 0x04bd35abn, 0xfeb0a7e4n, 0x03effbd2n,
];
const SHA_SCHEDULE = [
  0xeb24bf9en, 0x1558691fn, 0xa0c09ee2n, 0x0cfa32ban, 0xa622ee8cn, 0xd1dd9491n, 0xc0dd25a0n, 0xf9e70ab6n,
  0xf0c31573n, 0x7058ce4en, 0x7188e606n, 0x00e5ab33n, 0xd258b060n, 0x72766564n,
];
const SHA_ROUND = [
  0x428a2f98n, 0x71374491n, 0xb5c0fbcfn, 0xe9b5dba5n, 0x3956c25bn, 0x59f111f1n, 0x923f82a4n, 0xab1c5ed5n,
  0xd807aa98n, 0x12835b01n, 0x243185ben, 0x550c7dc3n, 0x72be5d74n, 0x80deb1fen, 0x9bdc06a7n, 0xc19bf174n,
  0xe49b69c1n, 0xefbe4786n, 0x0fc19dc6n, 0x240ca1ccn, 0x2de92c6fn, 0x4a7484aan, 0x5cb0a9dcn, 0x76f988dan,
  0x983e5152n, 0xa831c66dn, 0xb00327c8n, 0xbf597fc7n, 0xc6e00bf3n, 0xd5a79147n, 0x06ca6351n, 0x14292967n,
  0x27b70a85n, 0x2e1b2138n, 0x4d2c6dfcn, 0x53380d13n, 0x650a7354n, 0x766a0abbn, 0x81c2c92en, 0x92722c85n,
  0xa2bfe8a1n, 0xa81a664bn, 0xc24b8b70n, 0xc76c51a3n, 0xd192e819n, 0xd6990624n, 0xf40e3585n, 0x106aa070n,
  0x19a4c116n, 0x1e376c08n, 0x2748774cn, 0x34b0bcb5n, 0x391c0cb3n, 0x4ed8aa4an, 0x5b9cca4fn, 0x682e6ff3n,
  0x748f82een, 0x78a5636fn, 0x84c87814n, 0x8cc70208n, 0x90befffan, 0xa4506cebn, 0xbef9a3f7n, 0xc67178f2n,
];
const SHA_ADJ = 0xc9dc06a7n;
const SHA_BLOCK = SHA_ROUND.slice();
SHA_BLOCK[14] = SHA_ADJ;
const SHA_SIGMA0_ADJ = 0x059c0b80n;
const SHA_SIGMA1_ADJ = 0x000b92c0n;
const CS64_COEFFS: Array<[bigint, bigint]> = [
  [0xe82e91b1n, 0xb32700d0n], [0x44de24c6n, 0x88dff51dn], [0x3beb65bcn, 0x29514038n], [0xc89c5933n, 0xb328cbdfn],
  [0x8d1ec211n, 0xd405b4d5n], [0x314ef5d5n, 0x26e55f3cn], [0xe92491b1n, 0x607801c6n], [0xf0a5b9d5n, 0x82b2c1fbn],
  [0x06064cf3n, 0xfa51a3dan], [0xda79fa60n, 0x207cc464n], [0xbed20560n, 0x3c3c74f3n], [0x89f9c9f8n, 0xd2d14b61n],
  [0x35fa38c6n, 0xbb04a2c1n], [0xcb49e3c6n, 0xc5626167n],
];
const CS64_FACTOR = 0x82893933n;
const CS64_ADJ0 = 0xf2f90b1an;
const CS64_ADJ1 = 0x0b1a0000n;

const rol16 = (v: bigint): bigint => {
  const x = v & U32;
  return ((x << 16n) | (x >> 16n)) & U32;
};
const sigma0 = (v: bigint): bigint => ((v >> 7n) ^ (v << 25n) ^ (v >> 18n) ^ (v << 14n) ^ (v >> 3n)) & U32;
const sigma1 = (v: bigint): bigint => ((v >> 17n) ^ (v << 15n) ^ (v >> 19n) ^ (v << 13n) ^ (v >> 10n)) & U32;

function shaRounds(state: bigint[], words: bigint[], firstRound: number): bigint[] {
  let [a, b, c, d, e, f, g, h] = state;
  const k = firstRound === 14 ? SHA_BLOCK : SHA_ROUND;
  for (let i = firstRound; i < 64; i++) {
    const rotE = e * 0x100000001n;
    const rotA = a * 0x100000001n;
    const s1 = (rotE >> 6n) ^ (rotE >> 11n) ^ (rotE >> 25n);
    const ch = g ^ (e & (f ^ g));
    const t1 = h + s1 + ch + k[i] + words[i];
    const s0 = (rotA >> 2n) ^ (rotA >> 13n) ^ (rotA >> 22n);
    const maj = (a & b) | (c & (a | b));
    const t2 = s0 + maj;
    h = g;
    g = f;
    f = e;
    e = (d + t1) & U32;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) & U32;
  }
  return [a, b, c, d, e, f, g, h];
}

function expandSchedule(words: bigint[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    const x = words[i - 2];
    const y = words[i - 15];
    const s1 = (x >> 17n) ^ (x << 15n) ^ (x >> 19n) ^ (x << 13n) ^ (x >> 10n);
    const s0 = (y >> 7n) ^ (y << 25n) ^ (y >> 18n) ^ (y << 14n) ^ (y >> 3n);
    words.push((s1 + words[i - 7] + s0 + words[i - 16]) & U32);
  }
}

function shaInit(data: Buffer): bigint[] {
  const words: bigint[] = new Array<bigint>(14).fill(0n);
  words.push(BigInt(data.readUIntBE(0, 3)));
  words.push(BigInt(data.readUIntBE(3, 4)));
  for (let i = 16; i < 30; i++) {
    let value = SHA_SCHEDULE[i - 16];
    if (i - 2 >= 14) value += i === 16 ? sigma1(words[i - 2]) ^ SHA_SIGMA1_ADJ : sigma1(words[i - 2]);
    if (i - 7 >= 14) value += words[i - 7];
    if (i - 15 >= 14) value += i === 29 ? sigma0(words[i - 15]) ^ SHA_SIGMA0_ADJ : sigma0(words[i - 15]);
    words.push(value & U32);
  }
  words.push((sigma1(words[28]) + words[23] + sigma0(words[15]) + words[14] + SHA_ADJ - SHA_ROUND[14]) & U32);
  expandSchedule(words, 31);
  const working = shaRounds(SHA_STATE, words, 14);
  return SHA_INITIAL.map((x, i) => (x + working[i]) & U32);
}

function shaDigest(data: Buffer): Buffer {
  const length = 57 + data.length;
  const zeros = (((55 - length) % 64) + 64) % 64;
  const tail = Buffer.alloc(8);
  tail.writeBigUInt64BE(BigInt(length) * 8n);
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(zeros), tail]);
  let state = shaInit(data.subarray(0, 7));
  for (let off = 0; off < padded.length; off += 64) {
    const words: bigint[] = [];
    for (let j = 0; j < 16; j++) words.push(BigInt(padded.readUInt32BE(off + j * 4)));
    expandSchedule(words);
    const working = shaRounds(state, words, 0);
    state = state.map((x, i) => (x + working[i]) & U32);
  }
  const out = Buffer.alloc(32);
  state.forEach((x, i) => out.writeUInt32BE(Number(x), i * 4));
  return out;
}

function leWordsEven(buf: Buffer): bigint[] {
  const pad = (4 - (buf.length % 4)) % 4;
  const padded = Buffer.concat([buf, Buffer.alloc(pad)]);
  const words: bigint[] = [];
  for (let i = 0; i < padded.length; i += 4) words.push(BigInt(padded.readUInt32LE(i)));
  if (words.length % 2) words.push(0n);
  return words;
}

function cs64Digest(data: Buffer, digest: Buffer): [bigint, bigint] {
  let keyA = BigInt(digest.readUInt32LE(0));
  let keyB = BigInt(digest.readUInt32LE(4));
  keyA |= 1n;
  keyB |= 1n;
  const factors: [bigint, bigint] = [(keyA * CS64_FACTOR) & U32, (keyB * CS64_FACTOR) & U32];
  const terms: bigint[] = CS64_COEFFS.map(([coef], i) => (coef * factors[i % 2]) & U32);
  const offsets: bigint[] = CS64_COEFFS.map(([, off]) => off);
  const words = leWordsEven(Buffer.concat([Buffer.from([0]), data]));
  words.forEach((word, i) => {
    let term = word * (i % 2 === 0 ? keyA : keyB);
    let offset = rol16(word) * (i % 2 === 0 ? 0xef0569fbn : 0xc31713dbn);
    if (i === 0) {
      term += CS64_ADJ0 * factors[0];
      offset += CS64_ADJ1;
    }
    terms.push(term & U32);
    offsets.push(offset & U32);
  });
  let swapAcc = 0n;
  let swapLast = 0n;
  let state = 0n;
  let acc = 0n;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16((offsets[i] + x) & U32);
    let q = (t * 0x76f50f34n) & U32;
    swapAcc += (rol16(q) * 0xc3efea97n + q) & U32;
    t = rol16((offsets[i + 1] + y) & U32);
    q = (t * 0x1881ce3cn) & U32;
    swapLast = (rol16(q) * 0x35bd1ec9n + q) & U32;
    swapAcc = (swapAcc + swapLast) & U32;
    state = (state * keyA + x) & U32;
    state = (rol16(state) * 0xcf98b111n) & U32;
    state = (rol16(state) * 0x87085b9fn) & U32;
    state = (rol16(state) * 0x12ceb96dn) & U32;
    state = (rol16(state) * 0x257e1d83n) & U32;
    acc += state;
    t = (state * keyB + y) & U32;
    t = (rol16(t) * 0xa27416f5n) & U32;
    t = (rol16(t) * 0xd38396ffn) & U32;
    state = (rol16((rol16(t) * 0x7c932b89n) & U32) * 0xbfa49f69n) & U32;
    acc = (acc + state) & U32;
  }
  return [swapLast ^ state, swapAcc ^ acc];
}

/**
 * 生成 Sec-MS-GEC v2 token（`<16 hex>-<64 hex>` 大写）。
 * @param unixTimestamp 秒（可传小数）；默认当前时间。时间戳会向下取整到 300 秒。
 */
export function secMsGecV2(unixTimestamp?: number): string {
  let ticks = BigInt(Math.floor(unixTimestamp ?? Date.now() / 1000));
  ticks += 11644473600n; // Windows epoch (1601) 到 Unix epoch 的秒数
  ticks -= ticks % 300n;
  ticks *= 10000000n; // 100ns 单位
  const data = Buffer.from(`${ticks}${EDGE_TOKEN}`, 'ascii');
  const digest = shaDigest(data);
  const [w1, w2] = cs64Digest(data, digest);
  const packed = Buffer.alloc(8);
  packed.writeUInt32LE(Number(w1), 0);
  packed.writeUInt32LE(Number(w2), 4);
  return `${packed.toString('hex').toUpperCase()}-${digest.toString('hex').toUpperCase()}`;
}

/* ------------------------------ 最小 WebSocket 客户端 ------------------------------ */

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  const mask = crypto.randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

interface ConnHandlers {
  onText?: (text: string) => void;
  onBinary?: (data: Buffer) => void;
  onClose?: (code: number) => void;
}

class WsConn {
  private rx = Buffer.alloc(0);
  private frag: Buffer[] = [];
  private fragOp = 0;
  private closed = false;
  handlers: ConnHandlers = {};
  constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.rx = Buffer.concat([this.rx, chunk]);
      this.parse();
    });
    socket.on('close', () => this.markClosed(1006));
    socket.on('error', () => this.markClosed(1006));
  }
  private markClosed(code: number): void {
    if (this.closed) return;
    this.closed = true;
    this.handlers.onClose?.(code);
  }
  private parse(): void {
    for (;;) {
      if (this.rx.length < 2) return;
      const b0 = this.rx[0];
      const b1 = this.rx[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.rx.length < 4) return;
        len = this.rx.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.rx.length < 10) return;
        const big = this.rx.readBigUInt64BE(2);
        if (big > 0x4000000n) {
          this.destroy();
          return;
        }
        len = Number(big);
        off = 10;
      }
      let mask: Buffer | null = null;
      if (masked) {
        if (this.rx.length < off + 4) return;
        mask = this.rx.subarray(off, off + 4);
        off += 4;
      }
      if (this.rx.length < off + len) return;
      const payload = Buffer.from(this.rx.subarray(off, off + len));
      this.rx = this.rx.subarray(off + len);
      if (masked && mask) for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      if (opcode === 0x9) {
        this.write(0xa, payload);
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x8) {
        this.closed = true;
        try {
          this.socket.end();
        } catch {
          /* ignore */
        }
        this.handlers.onClose?.(payload.length >= 2 ? payload.readUInt16BE(0) : 1005);
        return;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        this.fragOp = opcode;
        this.frag = [payload];
      } else if (opcode === 0x0) {
        this.frag.push(payload);
      } else {
        continue;
      }
      if (fin) {
        const data = Buffer.concat(this.frag);
        this.frag = [];
        if (this.fragOp === 0x2) this.handlers.onBinary?.(data);
        else this.handlers.onText?.(data.toString('utf8'));
      }
    }
  }
  private write(opcode: number, payload: Buffer): void {
    if (this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(opcode, payload));
    } catch {
      /* ignore */
    }
  }
  sendText(text: string): void {
    this.write(0x1, Buffer.from(text, 'utf8'));
  }
  close(code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    const b = Buffer.alloc(2);
    b.writeUInt16BE(code, 0);
    this.write(0x8, b);
    setTimeout(() => {
      try {
        this.socket.destroy();
      } catch {
        /* ignore */
      }
    }, 150);
  }
  destroy(): void {
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
  }
}

interface UpgradeError extends Error {
  statusCode?: number;
  serverDateSec?: number;
}

function wsConnect(opts: {
  family: 4 | 0;
  skewSec: number;
  timeoutMs: number;
}): Promise<WsConn> {
  return new Promise((resolve, reject) => {
    const token = secMsGecV2(Date.now() / 1000 + opts.skewSec);
    const connId = crypto.randomBytes(16).toString('hex');
    const muid = crypto.randomBytes(16).toString('hex').toUpperCase();
    const wsPath = `/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TOKEN}&ConnectionId=${connId}&Sec-MS-GEC=${token}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`;
    const key = crypto.randomBytes(16).toString('base64');
    const req = https.request({
      host: EDGE_HOST,
      port: 443,
      path: wsPath,
      method: 'GET',
      family: opts.family,
      headers: {
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
        Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': EDGE_UA,
        'Accept-Encoding': 'identity',
        'Accept-Language': 'en-US,en;q=0.9',
        Cookie: `muid=${muid};`,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
    });
    const timer = setTimeout(() => {
      req.destroy(new Error(`连接 Edge TTS 超时（${Math.round(opts.timeoutMs / 1000)}s）`));
    }, opts.timeoutMs);
    const cleanup = () => clearTimeout(timer);
    req.on('upgrade', (res, socket, head) => {
      cleanup();
      if (res.statusCode !== 101) {
        socket.destroy();
        const err: UpgradeError = new Error(`Edge TTS 握手失败：HTTP ${res.statusCode}`);
        err.statusCode = res.statusCode;
        reject(err);
        return;
      }
      const expect = crypto
        .createHash('sha1')
        .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      if (res.headers['sec-websocket-accept'] !== expect) {
        socket.destroy();
        reject(new Error('Edge TTS 握手校验失败'));
        return;
      }
      socket.setNoDelay(true);
      const conn = new WsConn(socket);
      if (head && head.length) {
        // 升级响应后紧跟的帧（罕见）：直接喂给解析器
        (conn as unknown as { rx: Buffer }).rx = Buffer.concat([head]);
        (conn as unknown as { parse: () => void }).parse();
      }
      resolve(conn);
    });
    req.on('response', (res) => {
      cleanup();
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const err: UpgradeError = new Error(
          `Edge TTS 握手被拒：HTTP ${res.statusCode}${res.headers.date ? `（Date: ${res.headers.date}）` : ''}`,
        );
        err.statusCode = res.statusCode;
        const parsedDate = res.headers.date ? Date.parse(res.headers.date) : Number.NaN;
        if (Number.isFinite(parsedDate)) err.serverDateSec = parsedDate / 1000;
        const body = Buffer.concat(chunks).toString('utf8').trim();
        if (body) err.message += `：${body.slice(0, 160)}`;
        reject(err);
      });
    });
    req.on('error', (err) => {
      cleanup();
      reject(err);
    });
    req.end();
  });
}

/** 打开 Edge WS：优先 IPv4（本机 IPv6 直连 bing 会被 reset）；403 时按服务端 Date 校准时钟重试一次。 */
async function openEdgeWs(timeoutMs: number): Promise<WsConn> {
  let skewSec = 0;
  let lastErr: unknown;
  for (const family of [4, 0] as const) {
    for (let drmTry = 0; drmTry < 2; drmTry++) {
      const startedAt = Date.now();
      try {
        return await wsConnect({ family, skewSec, timeoutMs: Math.max(1500, timeoutMs - (Date.now() - startedAt)) });
      } catch (err) {
        lastErr = err;
        const e = err as UpgradeError;
        if (e.statusCode === 403 && typeof e.serverDateSec === 'number' && drmTry === 0) {
          skewSec = e.serverDateSec - Date.now() / 1000;
          continue; // 同一 family 用校准后的时间戳重试
        }
        break; // 该 family 失败，换下一个
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

/* ------------------------------ 协议：合成本段 ------------------------------ */

function dateToWsString(d = new Date()): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${days[d.getUTCDay()]} ${months[d.getUTCMonth()]} ${p(d.getUTCDate())} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`;
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 去掉服务端不支持的不可见控制字符（vertical tab 等），换成空格。 */
export function cleanEdgeText(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    out += (code >= 0 && code <= 8) || (code >= 11 && code <= 12) || (code >= 14 && code <= 31) ? ' ' : ch;
  }
  return out;
}

/** 短音色名 → 服务端 SSML voice name：`zh-CN-XiaoxiaoNeural` → `Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)`。 */
export function edgeVoiceName(shortVoice: string): string {
  const voice = (shortVoice || EDGE_DEFAULT_VOICE).trim();
  if (/^Microsoft Server Speech Text to Speech Voice \(/.test(voice)) return voice;
  const m = /^([a-z]{2,3}-[A-Za-z]{2,4}(?:-[a-z0-9]+)?)-([^,]+)$/.exec(voice);
  if (!m) return `Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)`;
  return `Microsoft Server Speech Text to Speech Voice (${m[1]}, ${m[2]})`;
}

/**
 * 把文本切成每块（XML 转义后）不超过 maxBytes 字节的片段，尽量在句末/标点处切。
 * 返回的是「原文」片段（发送前再转义）。
 */
export function splitEdgeChunks(text: string, maxBytes = 3600): string[] {
  const chunks: string[] = [];
  let rest = text;
  const boundary = /[。！？!?；;\n]/;
  while (rest.length > 0) {
    let escapedLen = 0;
    let cut = 0;
    let lastBoundary = -1;
    let lastSpace = -1;
    for (let i = 0; i < rest.length; i++) {
      const ch = rest[i];
      const add = ch === '&' ? 5 : ch === '<' || ch === '>' ? 4 : ch === '"' || ch === "'" ? 6 : Buffer.byteLength(ch, 'utf8');
      if (escapedLen + add > maxBytes && cut > 0) break;
      escapedLen += add;
      cut = i + 1;
      if (boundary.test(ch)) lastBoundary = cut;
      if (ch === ' ' || ch === '，' || ch === ',') lastSpace = cut;
    }
    if (cut < rest.length) {
      const prefer = lastBoundary > cut * 0.5 ? lastBoundary : lastSpace > cut * 0.5 ? lastSpace : cut;
      const candidate = rest.slice(0, prefer).trim();
      if (candidate) {
        chunks.push(candidate);
        rest = rest.slice(prefer).trimStart();
        continue;
      }
    }
    const tail = rest.trim();
    if (tail) chunks.push(tail);
    break;
  }
  return chunks;
}

export interface EdgeChunkResult {
  audio: Buffer;
  frames: number;
}

/** 用一条 WS 连接合成一段（≤ maxBytes）文本，返回 mp3 字节。 */
async function synthesizeEdgeChunk(
  text: string,
  shortVoice: string,
  timeoutMs: number,
): Promise<EdgeChunkResult> {
  const ws = await openEdgeWs(Math.min(timeoutMs, 12_000));
  const audioChunks: Buffer[] = [];
  let binaryFrames = 0;
  let settled = false;
  const done = new Promise<Buffer>((resolve, reject) => {
    const finish = (err: Error | null, value?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value ?? Buffer.alloc(0));
    };
    const timer = setTimeout(() => {
      finish(new Error(`Edge TTS 合成超时（${Math.round(timeoutMs / 1000)}s）`));
      ws.destroy();
    }, timeoutMs);
    ws.handlers = {
      onBinary: (data) => {
        binaryFrames++;
        if (data.length < 4) return;
        // 帧结构：[2 字节大端 header 长度][header 文本][mp3 数据]；header 长度不含最前面 2 字节
        const hlen = data.readUInt16BE(0);
        let payload: Buffer;
        if (hlen > 0 && hlen + 2 <= data.length) {
          payload = data.subarray(hlen + 2);
        } else {
          const idx = data.indexOf('\r\n\r\n');
          payload = idx >= 0 ? data.subarray(idx + 4) : Buffer.alloc(0);
        }
        if (payload.length > 0) audioChunks.push(Buffer.from(payload));
      },
      onText: (msg) => {
        const headEnd = msg.indexOf('\r\n\r\n');
        const head = headEnd >= 0 ? msg.slice(0, headEnd) : msg.slice(0, 400);
        const m = /(?:^|\r\n)Path:([^\r\n]+)/.exec(head);
        if (m && m[1].trim() === 'turn.end') {
          finish(null, Buffer.concat(audioChunks));
          try {
            ws.close(1000);
          } catch {
            /* ignore */
          }
        }
      },
      onClose: (code) => {
        if (audioChunks.length === 0) finish(new Error(`Edge TTS 连接提前关闭（code=${code}），未收到音频`));
      },
    };
  });

  const timestamp = dateToWsString();
  const speechConfig =
    `X-Timestamp:${timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
    `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"${EDGE_OUTPUT_FORMAT}"}}}}\r\n`;
  const ssml =
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
    `<voice name='${edgeVoiceName(shortVoice)}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
  const ssmlRequest =
    `X-RequestId:${crypto.randomBytes(16).toString('hex')}\r\nContent-Type:application/ssml+xml\r\n` +
    `X-Timestamp:${timestamp}Z\r\nPath:ssml\r\n\r\n${ssml}`;
  ws.sendText(speechConfig);
  ws.sendText(ssmlRequest);
  const audio = await done;
  if (audio.length === 0) throw new Error('Edge TTS 没有返回音频');
  return { audio, frames: binaryFrames };
}

export interface EdgeSynthOptions {
  /** 短音色名，如 zh-CN-XiaoxiaoNeural；默认 EDGE_DEFAULT_VOICE */
  voice?: string;
  /** 整次合成（含所有分块）超时，默认 20s */
  timeoutMs?: number;
}

export interface EdgeSynthResult {
  audio: Buffer;
  voice: string;
  chunks: number;
  elapsedMs: number;
}

/**
 * Edge TTS 合成：返回 mp3 字节。长文本自动分块（每块 ~3.6KB）并顺序拼接。
 * 失败抛普通 Error（message 为可读原因）；调用方（tts.ts 的 provider 链）负责回退。
 */
export async function synthesizeEdgeMp3(rawText: string, opts: EdgeSynthOptions = {}): Promise<EdgeSynthResult> {
  const started = Date.now();
  const text = cleanEdgeText(String(rawText ?? '')).trim();
  if (!text) throw new Error('Edge TTS 文本为空');
  const voice = opts.voice || process.env.RADIO_TTS_EDGE_VOICE || EDGE_DEFAULT_VOICE;
  const timeoutMs = Math.max(3000, Number(opts.timeoutMs ?? process.env.RADIO_TTS_EDGE_TIMEOUT_MS ?? 20_000) || 20_000);
  const chunks = splitEdgeChunks(text, 3600);
  const audios: Buffer[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining < 1500) throw new Error(`Edge TTS 超时（${Math.round(timeoutMs / 1000)}s）`);
    const perChunk = Math.max(1500, Math.min(remaining, 15_000));
    const part = await synthesizeEdgeChunk(chunks[i], voice, perChunk);
    audios.push(part.audio);
  }
  return { audio: Buffer.concat(audios), voice, chunks: chunks.length, elapsedMs: Date.now() - started };
}
