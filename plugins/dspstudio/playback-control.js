'use strict';

// A small server-side bridge to Volumio's own local player API. Workbench
// pages never call port 3000 directly: the session and CSRF checks stay here.
const http = require('http');

function cleanText(value, limit) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

class VolumioPlayback {
  constructor(options = {}) {
    this._host = options.host || '127.0.0.1';
    this._port = Number(options.port || 3000);
    this._timeoutMs = Number(options.timeoutMs || 4000);
  }

  _request(path) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        if (error) reject(error); else resolve(value);
      };
      const req = http.request({
        host: this._host, port: this._port, path, method: 'GET',
        headers: { Accept: 'application/json' },
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { if (body.length < 65536) body += chunk; });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const error = new Error(`Volumio player API returned HTTP ${res.statusCode}`);
            error.code = 'PLAYBACK_UNAVAILABLE';
            finish(error);
            return;
          }
          try {
            finish(null, body ? JSON.parse(body) : {});
          } catch (_) {
            const error = new Error('Volumio player API returned invalid data');
            error.code = 'PLAYBACK_UNAVAILABLE';
            finish(error);
          }
        });
      });
      req.on('timeout', () => {
        const error = new Error('Volumio player API timed out');
        error.code = 'PLAYBACK_TIMEOUT';
        req.destroy(error);
        finish(error);
      });
      req.on('error', (cause) => {
        if (cause && cause.code === 'PLAYBACK_TIMEOUT') { finish(cause); return; }
        const error = new Error('Volumio player is unavailable');
        error.code = 'PLAYBACK_UNAVAILABLE';
        finish(error);
      });
      req.setTimeout(this._timeoutMs);
      req.end();
    });
  }

  async getState() {
    const raw = await this._request('/api/v1/getState');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      const error = new Error('Volumio player API returned an incomplete state');
      error.code = 'PLAYBACK_UNAVAILABLE';
      throw error;
    }
    const status = raw.status === 'play' || raw.status === 'pause' || raw.status === 'stop' ? raw.status : 'stop';
    return {
      status,
      playing: status === 'play',
      title: cleanText(raw.title || raw.name, 180),
      artist: cleanText(raw.artist, 180),
      service: cleanText(raw.service, 40),
    };
  }

  async toggle() {
    // Volumio maps this fixed command to the active music service. The player
    // itself makes the play/pause decision; the browser cannot choose a path.
    await this._request('/api/v1/commands/?cmd=toggle');
    return this.getState();
  }
}

module.exports = { VolumioPlayback };
