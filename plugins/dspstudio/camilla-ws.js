'use strict';

// A deliberately small RFC 6455 client and CamillaDSP command channel.
// The plugin ships without a websocket dependency, and Node 20 on Volumio
// predates the global WebSocket client.  This module is used only on the
// loopback interface of the Raspberry Pi; it never listens on the LAN.

const crypto = require('crypto');
const EventEmitter = require('events');
const net = require('net');

const MAX_FRAME = 8 * 1024 * 1024;

function encodeFrame(opcode, payload, mask) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  if (data.length > 65535) throw new Error('websocket frame is too large');
  const head = [];
  head.push(0x80 | opcode);
  const masked = mask ? 0x80 : 0;
  if (data.length < 126) head.push(masked | data.length);
  else { head.push(masked | 126, data.length >> 8, data.length & 255); }
  if (!mask) return Buffer.concat([Buffer.from(head), data]);
  const key = crypto.randomBytes(4);
  const body = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 1) body[i] = data[i] ^ key[i % 4];
  return Buffer.concat([Buffer.from(head), key, body]);
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset]; const second = buffer[offset + 1];
    const opcode = first & 15; const masked = (second & 128) !== 0; let length = second & 127;
    let cursor = offset + 2;
    if (first & 0x70) throw new Error('unsupported websocket extension');
    if (length === 126) {
      if (buffer.length < cursor + 2) break;
      length = buffer.readUInt16BE(cursor); cursor += 2;
    } else if (length === 127) {
      if (buffer.length < cursor + 8) break;
      const high = buffer.readUInt32BE(cursor); const low = buffer.readUInt32BE(cursor + 4);
      if (high !== 0) throw new Error('websocket frame is too large');
      length = low; cursor += 8;
    }
    if (length > MAX_FRAME) throw new Error('websocket frame is too large');
    if (masked) { if (buffer.length < cursor + 4) break; cursor += 4; }
    if (buffer.length < cursor + length) break;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (masked) {
      const key = buffer.subarray(cursor - 4, cursor);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= key[i % 4];
    }
    frames.push({ fin: Boolean(first & 0x80), opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

class CamillaSocket extends EventEmitter {
  constructor(options) {
    super();
    const settings = options || {};
    this.host = settings.host || '127.0.0.1';
    this.port = Number(settings.port) || 1234;
    this.timeoutMs = Number(settings.connectTimeoutMs) || 1500;
    this.socket = null;
    this.connected = false;
    this._buffer = Buffer.alloc(0);
    this._fragments = [];
  }

  connect() {
    if (this.connected) return Promise.resolve();
    if (this.socket) return Promise.reject(new Error('connection already in progress'));
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      this.socket = socket;
      let upgraded = false;
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        this._discard();
        reject(error);
      };
      socket.setNoDelay(true);
      socket.setTimeout(this.timeoutMs, () => fail(new Error('websocket connect timeout')));
      socket.once('error', fail);
      socket.once('connect', () => {
        const key = crypto.randomBytes(16).toString('base64');
        const expected = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        this._expectedAccept = expected;
        socket.write([
          `GET / HTTP/1.1`, `Host: ${this.host}:${this.port}`, 'Upgrade: websocket', 'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`, 'Sec-WebSocket-Version: 13', '', '',
        ].join('\r\n'));
      });
      const onData = (chunk) => {
        this._buffer = Buffer.concat([this._buffer, chunk]);
        if (!upgraded) {
          const end = this._buffer.indexOf('\r\n\r\n');
          if (end < 0) { if (this._buffer.length > 16384) fail(new Error('invalid websocket handshake')); return; }
          const head = this._buffer.subarray(0, end).toString('ascii').split('\r\n');
          if (!/^HTTP\/1\.1 101\b/.test(head[0] || '')) { fail(new Error('websocket upgrade refused')); return; }
          const headers = {};
          for (const line of head.slice(1)) { const at = line.indexOf(':'); if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim(); }
          if (headers['sec-websocket-accept'] !== this._expectedAccept) { fail(new Error('websocket accept mismatch')); return; }
          upgraded = true; this.connected = true; settled = true;
          socket.setTimeout(0);
          this._buffer = this._buffer.subarray(end + 4);
          socket.removeListener('error', fail);
          socket.on('error', (error) => this.emit('error', error));
          socket.on('close', () => this._closed());
          resolve();
        }
        this._consume();
      };
      socket.on('data', onData);
      socket.once('close', () => { if (!settled) fail(new Error('websocket closed during handshake')); });
    });
  }

  _consume() {
    let decoded;
    try { decoded = decodeFrames(this._buffer); } catch (error) { this.destroy(error); return; }
    this._buffer = decoded.rest;
    for (const frame of decoded.frames) {
      if (frame.opcode === 0x9) { try { this._write(0xA, frame.payload); } catch (_) {} continue; }
      if (frame.opcode === 0xA) continue;
      if (frame.opcode === 0x8) { try { this._write(0x8, Buffer.alloc(0)); } catch (_) {} this.socket.end(); return; }
      if (frame.opcode === 0x1 || frame.opcode === 0x2 || frame.opcode === 0x0) {
        this._fragments.push(frame.payload);
        if (frame.fin) {
          const payload = Buffer.concat(this._fragments); this._fragments = [];
          this.emit('message', frame.opcode === 0x2 ? payload : payload.toString('utf8'));
        }
        continue;
      }
      this.destroy(new Error('unsupported websocket opcode'));
      return;
    }
  }

  _write(opcode, payload) { if (this.socket && !this.socket.destroyed) this.socket.write(encodeFrame(opcode, payload, true)); }
  send(text) {
    if (!this.connected) throw new Error('websocket is not connected');
    this._write(0x1, Buffer.from(String(text), 'utf8'));
  }
  _discard() {
    const socket = this.socket; this.socket = null; this.connected = false;
    if (socket) { socket.removeAllListeners('data'); socket.destroy(); }
  }
  _closed() { this.socket = null; this.connected = false; this.emit('close'); }
  destroy(error) {
    this._discard();
    if (error) this.emit('error', error);
  }
  close() {
    if (!this.socket) return;
    try { if (this.connected) this._write(0x8, Buffer.alloc(0)); } catch (_) {}
    this._discard();
  }
}

class CamillaChannel extends EventEmitter {
  constructor(options) {
    super();
    const settings = options || {};
    this.socketOptions = settings.socketOptions || settings;
    this.commandTimeoutMs = Number(settings.commandTimeoutMs) || 1200;
    this.reconnectMs = Number(settings.reconnectMs) || 1500;
    this.socket = null;
    this._connecting = null;
    this._pending = new Map();
    this._closedByUser = false;
    this._reconnectTimer = null;
  }

  async connect() {
    if (this.socket && this.socket.connected) return;
    if (this._closedByUser) throw new Error('channel closed');
    if (this._connecting) return this._connecting;
    this._connecting = (async () => {
      const socket = new CamillaSocket(this.socketOptions);
      this.socket = socket;
      socket.on('message', (text) => this._message(text));
      socket.on('close', () => this._lost(socket, new Error('CamillaDSP websocket closed')));
      socket.on('error', (error) => this._lost(socket, error));
      try { await socket.connect(); } catch (error) { this._lost(socket, error); throw error; }
    })();
    try { await this._connecting; } finally { this._connecting = null; }
  }

  _lost(socket, error) {
    if (this.socket !== socket) return;
    this.socket = null;
    for (const [key, pending] of this._pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this._pending.delete(key);
    }
    this.emit('disconnected', error);
  }

  _message(text) {
    let parsed;
    try { parsed = JSON.parse(String(text)); } catch (_) { return; }
    if (!parsed || typeof parsed !== 'object') return;
    const key = Object.keys(parsed)[0]; if (!key) return;
    const pending = this._pending.get(key); if (!pending) return;
    this._pending.delete(key); clearTimeout(pending.timer);
    const reply = parsed[key] || {};
    if (reply.result !== 'Ok') { const error = new Error(reply.value || reply.result || 'CamillaDSP refused the command'); error.camilla = reply; pending.reject(error); }
    else pending.resolve(reply.value === undefined ? null : reply.value);
  }

  async command(name, value) {
    await this.connect();
    const socket = this.socket;
    if (!socket || !socket.connected) throw new Error('CamillaDSP is not connected');
    if (this._pending.has(name)) throw new Error(`a ${name} request is already pending`);
    const payload = JSON.stringify({ [name]: value === undefined ? null : value });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pending.get(name)) this._pending.delete(name);
        reject(new Error(`CamillaDSP did not answer ${name}`));
      }, this.commandTimeoutMs);
      if (timer.unref) timer.unref();
      this._pending.set(name, { resolve, reject, timer });
      try { socket.send(payload); } catch (error) {
        clearTimeout(timer); this._pending.delete(name); reject(error);
      }
    });
  }

  close() {
    this._closedByUser = true;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    if (this.socket) { const socket = this.socket; this.socket = null; socket.close(); }
    for (const pending of this._pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('channel closed')); }
    this._pending.clear();
  }
}

module.exports = { CamillaSocket, CamillaChannel, encodeFrame, decodeFrames };
