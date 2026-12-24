'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DiagnosticLog = require('../plugins/boot-tuner/diagnostic-log');
const LINES = ['error', 'warn'];

class FakeTransport {
  constructor(options) {
    this.level = options.level;
    this.log = null;
  }
}

function fakeLogger() {
  const logger = {
    transports: [],
    add(transport) { this.transports.push(transport); },
    remove(transport) {
      const index = this.transports.indexOf(transport);
      if (index !== -1) this.transports.splice(index, 1);
    },
    emit(level, ...args) {
      if (!LINES.includes(level)) return;
      const info = { level, message: args[0] };
      info[Symbol.for('splat')] = args.slice(1);
      for (const transport of this.transports.slice()) {
        if (transport.log) transport.log(info, () => {});
      }
    },
    error(...args) { this.emit('error', ...args); },
    warn(...args) { this.emit('warn', ...args); },
    info(...args) { this.emit('info', ...args); }
  };
  return logger;
}

function makeProcess() {
  const proc = new EventEmitter();
  proc.pid = 4321;
  proc.uptime = () => 12;
  proc.memoryUsage = () => ({ rss: 64 * 1048576, heapUsed: 8 * 1048576 });
  return proc;
}

test('global log: attaches to the shared logger and console, masks secrets, and detaches when disabled', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volumio-diagnostics-'));
  try {
    const file = path.join(dir, 'diagnostic.log');
    const proc = makeProcess();
    const logger = fakeLogger();
    const consoleCalls = [];
    const fakeConsole = {
      warn: (...args) => consoleCalls.push(['warn', ...args]),
      error: (...args) => consoleCalls.push(['error', ...args])
    };
    const originalWarn = fakeConsole.warn;
    const originalError = fakeConsole.error;
    const d = new DiagnosticLog({
      file, maxBytes: 5000, maxBackups: 2,
      process: proc, logger, Transport: FakeTransport, console: fakeConsole
    });
    d.setSecret('secret-login-token');

    logger.error('before enable');
    fakeConsole.error('before enable');
    consoleCalls.length = 0;
    assert.equal(fs.existsSync(file), false);
    assert.equal(logger.transports.length, 0);
    assert.equal(proc.listenerCount('uncaughtExceptionMonitor'), 0);

    assert.equal(d.setEnabled(true), true);
    assert.equal(d.enabled, true);
    assert.equal(logger.transports.length, 1);
    assert.equal(logger.transports[0].level, 'warn');
    assert.notEqual(fakeConsole.warn, originalWarn);
    assert.notEqual(fakeConsole.error, originalError);
    assert.equal(proc.listenerCount('uncaughtExceptionMonitor'), 1);
    assert.equal(proc.listenerCount('warning'), 1);
    assert.equal(proc.listenerCount('exit'), 1);

    const transport = logger.transports[0];
    const error = new Error('boom');
    transport.log({
      level: 'error',
      message: 'OAuth failed boom Authorization: Bearer abc.def password=hunter2',
      [Symbol.for('splat')]: [error]
    }, () => {});
    logger.warn('token=inspect42 secret-login-token still here');
    logger.info('ordinary message');
    fakeConsole.warn('console token=console-secret');
    fakeConsole.error('console failure', new Error('console boom'));

    assert.equal(consoleCalls.length, 2);
    assert.equal(consoleCalls[0][0], 'warn');
    assert.equal(consoleCalls[1][0], 'error');
    let text = fs.readFileSync(file, 'utf8');
    assert.ok(text.indexOf('[ERROR] [pid') !== -1);
    assert.ok(text.indexOf('[logger] OAuth failed') !== -1);
    assert.ok(text.indexOf('Error: boom') !== -1);
    assert.ok(text.indexOf('at ') !== -1);
    assert.ok(text.indexOf('[logger] token=') !== -1);
    assert.ok(text.indexOf('[console] console token=') !== -1);
    assert.ok(text.indexOf('[console] console failure') !== -1);
    assert.ok(text.indexOf('console boom') !== -1);
    assert.equal(text.indexOf('ordinary message'), -1);
    assert.ok(text.indexOf('diagnostic logging enabled') !== -1);
    assert.ok(text.indexOf('[REDACTED]') !== -1);
    for (const leaked of ['abc.def', 'hunter2', 'inspect42', 'secret-login-token', 'console-secret']) {
      assert.equal(text.indexOf(leaked), -1, 'secret leaked: ' + leaked);
    }

    // Ротации создаются этим же журналом; выключение удаляет и их.
    fs.writeFileSync(file + '.1', 'old rotation 1');
    fs.writeFileSync(file + '.2', 'old rotation 2');
    assert.equal(d.setEnabled(false), true);
    assert.equal(d.enabled, false);
    assert.equal(logger.transports.length, 0);
    assert.equal(fakeConsole.warn, originalWarn);
    assert.equal(fakeConsole.error, originalError);
    assert.equal(proc.listenerCount('uncaughtExceptionMonitor'), 0);
    assert.equal(proc.listenerCount('warning'), 0);
    assert.equal(proc.listenerCount('exit'), 0);
    assert.deepEqual(fs.readdirSync(dir), []);

    // Даже сохранённая где-то ссылка на старый transport не пишет после
    // выключения и не воссоздаёт удалённый файл.
    transport.log({ level: 'error', message: 'after disable' }, () => {});
    logger.error('after disable');
    fakeConsole.error('after disable');
    d.info('after disable');
    assert.equal(fs.existsSync(file), false);
    assert.equal(consoleCalls.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('global log: process failures are recorded and suspend preserves the file without capture', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volumio-diagnostics-'));
  try {
    const file = path.join(dir, 'crash.log');
    const proc = makeProcess();
    let handledRejections = 0;
    proc.on('unhandledRejection', () => { handledRejections++; });
    const d = new DiagnosticLog({ file, process: proc, Transport: FakeTransport });
    d.setEnabled(true);
    proc.emit('uncaughtExceptionMonitor', new Error('fatal crash'), 'uncaughtException');
    proc.emit('unhandledRejection', new Error('rejected task'), Promise.resolve());
    proc.emit('warning', new Error('slow warning'));
    proc.emit('exit', 7);

    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.indexOf('fatal crash') !== -1);
    assert.ok(text.indexOf('uncaughtException') !== -1);
    assert.ok(text.indexOf('rejected task') !== -1);
    assert.ok(text.indexOf('[WARN]') !== -1);
    assert.ok(text.indexOf('slow warning') !== -1);
    assert.ok(text.indexOf('process exit, code=7') !== -1);
    assert.ok(text.indexOf('pid 4321') !== -1);
    assert.ok(text.indexOf('rss 64MB') !== -1);
    assert.equal(handledRejections, 1);

    const sizeBefore = fs.statSync(file).size;
    d.suspend();
    assert.equal(d.enabled, false);
    assert.equal(fs.statSync(file).size, sizeBefore);
    assert.equal(proc.listenerCount('uncaughtExceptionMonitor'), 0);
    assert.equal(proc.listenerCount('unhandledRejection'), 1);
    assert.equal(proc.listenerCount('exit'), 0);
    assert.equal(handledRejections, 1);

    // При следующем включении старое содержимое сохраняется, пока кнопку
    // действительно не выключат.
    d.setEnabled(true);
    assert.ok(fs.readFileSync(file, 'utf8').indexOf('fatal crash') !== -1);
    d.setEnabled(false);
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('global log: rotates to the size limit and clears active file and all rotations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volumio-diagnostics-'));
  try {
    const file = path.join(dir, 'rotated.log');
    const d = new DiagnosticLog({
      file, maxBytes: 320, maxBackups: 2,
      process: makeProcess(), Transport: FakeTransport
    });
    d.setEnabled(true);
    for (let i = 0; i < 30; i++) {
      d._write('ERROR', 'rotation', ['record ' + i + ' ' + 'x'.repeat(90)]);
    }
    assert.ok(fs.statSync(file).size <= 320);
    assert.ok(fs.statSync(file + '.1').size <= 320);
    assert.ok(fs.statSync(file + '.2').size <= 320);
    assert.equal(fs.existsSync(file + '.3'), false);
    assert.equal(d.setEnabled(false), true);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
