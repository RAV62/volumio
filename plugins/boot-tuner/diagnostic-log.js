'use strict';

// Общий журнал ошибок Volumio. Включается переключателем в настройках
// «Тюнера загрузки» и пишется синхронно: записи должны пережить неожиданный
// перезапуск процесса, поэтому буферизация здесь не используется.
//
// Перехватываются три источника:
//   * общий winston-logger Volumio (ошибки и предупреждения плагинов и ядра);
//   * прямые вызовы console.warn/console.error;
//   * необработанные исключения, отказы промисов и process warning.
var fs = require('fs');
var path = require('path');
var util = require('util');

var MAX_BYTES = 1024 * 1024;
var MAX_BACKUPS = 3;
var REDACTED = '[REDACTED]';

function truthy(value) {
    return value === true || value === 1 || value === '1' || value === 'true';
}

function DiagnosticLog(options) {
    options = options || {};
    this.file = options.file || '';
    this.maxBytes = options.maxBytes || MAX_BYTES;
    this.maxBackups = options.maxBackups === undefined ? MAX_BACKUPS : options.maxBackups;
    this.enabled = false;
    this.processRef = options.process || process;
    this.logger = options.logger || null;
    this.Transport = options.Transport || null;
    this.consoleRef = options.console || console;
    this.secrets = [];

    this._transport = null;
    this._hooksAttached = false;
    this._consoleAttached = false;
    this._originalConsoleWarn = null;
    this._originalConsoleError = null;

    var self = this;
    this._onUncaught = function (err, origin) {
        self._write('ERROR', 'uncaughtException' +
            (origin ? ' (' + origin + ')' : ''), [err]);
    };
    this._onUnhandled = function (reason) {
        self._write('ERROR', 'unhandledRejection', [reason]);
    };
    this._onWarning = function (warning) {
        self._write('WARN', 'process warning', [warning]);
    };
    this._onExit = function (code) {
        self._write('INFO', 'process exit, code=' + code);
    };

    this._consoleWarn = function () {
        var args = Array.prototype.slice.call(arguments);
        try { self._write('WARN', 'console', args); } catch (e) { /* журнал не должен мешать */ }
        return self._originalConsoleWarn.apply(self.consoleRef, args);
    };
    this._consoleError = function () {
        var args = Array.prototype.slice.call(arguments);
        try { self._write('ERROR', 'console', args); } catch (e) { /* журнал не должен мешать */ }
        return self._originalConsoleError.apply(self.consoleRef, args);
    };
}

DiagnosticLog.truthy = truthy;

DiagnosticLog.prototype.setFile = function (file) {
    this.file = file || '';
};

DiagnosticLog.prototype.setSecret = function (secret) {
    if (secret === undefined || secret === null || secret === false) {
        return;
    }
    secret = String(secret);
    if (secret.length < 4 || secret === 'none') {
        return;
    }
    if (this.secrets.indexOf(secret) === -1) {
        this.secrets.push(secret);
    }
};

DiagnosticLog.prototype._attachLogger = function () {
    if (this._transport || !this.logger || typeof this.logger.add !== 'function' || !this.Transport) {
        return false;
    }
    var self = this;
    try {
        var transport = new this.Transport({ level: 'warn' });
        transport.log = function (info, callback) {
            try {
                if (self.enabled && info) {
                    var level = String(info.level || '').toLowerCase();
                    if (level === 'warn' || level === 'error') {
                        self._write(level === 'error' ? 'ERROR' : 'WARN', 'logger', [self._formatInfo(info)]);
                    }
                }
            } catch (e) { /* сбой журнала не должен ломать logger */ }
            if (typeof callback === 'function') {
                callback(null);
            }
        };
        this.logger.add(transport);
        this._transport = transport;
        return true;
    } catch (e) {
        this._transport = null;
        return false;
    }
};

// Winston передаёт в transport уже собранный info.message. Если последним
// аргументом был Error, его текст может быть включён в message без стека;
// стек лежит в info[splat]. Добавляем его, не дублируя уже имеющийся.
DiagnosticLog.prototype._formatInfo = function (info) {
    var text = info && info.message !== undefined && info.message !== null ?
        String(info.message) : '';
    var splat = info ? info[Symbol.for('splat')] : null;
    if (Array.isArray(splat)) {
        splat.forEach(function (arg) {
            if (arg instanceof Error) {
                var details = arg.stack || String(arg);
                if (text.indexOf(details) === -1) {
                    text += (text ? '\n' : '') + details;
                }
            }
        });
    }
    return text;
};

DiagnosticLog.prototype._detachLogger = function () {
    if (!this._transport) {
        return;
    }
    var transport = this._transport;
    this._transport = null;
    try {
        if (this.logger && typeof this.logger.remove === 'function') {
            this.logger.remove(transport);
        }
    } catch (e) { /* logger мог быть уже пересоздан */ }
};

DiagnosticLog.prototype._attachConsole = function () {
    var c = this.consoleRef;
    if (this._consoleAttached || !c) {
        return;
    }
    try {
        if (typeof c.warn === 'function') {
            this._originalConsoleWarn = c.warn;
            c.warn = this._consoleWarn;
        }
        if (typeof c.error === 'function') {
            this._originalConsoleError = c.error;
            c.error = this._consoleError;
        }
        this._consoleAttached = true;
    } catch (e) {
        this._detachConsole();
    }
};

DiagnosticLog.prototype._detachConsole = function () {
    var c = this.consoleRef;
    if (this._consoleAttached && c) {
        try {
            if (c.warn === this._consoleWarn) {
                c.warn = this._originalConsoleWarn;
            }
            if (c.error === this._consoleError) {
                c.error = this._originalConsoleError;
            }
        } catch (e) { /* console мог быть уже заменён */ }
    }
    this._consoleAttached = false;
    this._originalConsoleWarn = null;
    this._originalConsoleError = null;
};

DiagnosticLog.prototype._sanitize = function (text) {
    text = String(text);
    // Сначала вырезаем секреты из типичных пар ключ=значение, которые могли
    // попасть в сообщение об ошибке HTTP-клиента или в URL потока.
    text = text.replace(
        /((?:["']?(?:access[_-]?token|oauth[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization|proxy-authorization)["']?)\s*[:=]\s*["']?)(?:(?:Bearer|OAuth)\s+)?[^\s,;&"'}\]]+/gi,
        function (match, prefix) { return prefix + REDACTED; }
    );
    text = text.replace(/([\?&](?:token|key|access_token|oauth_token|password|secret)=)[^&\s"'<>]+/gi,
        '$1' + REDACTED);
    this.secrets.forEach(function (secret) {
        text = text.split(secret).join(REDACTED);
    });
    return text;
};

DiagnosticLog.prototype._rotate = function (nextBytes) {
    var size = 0;
    try {
        size = fs.statSync(this.file).size;
    } catch (e) {
        size = 0;
    }
    if (size === 0 || size + nextBytes <= this.maxBytes) {
        return;
    }
    try {
        if (this.maxBackups <= 0) {
            fs.unlinkSync(this.file);
            return;
        }
        try {
            fs.unlinkSync(this.file + '.' + this.maxBackups);
        } catch (e) { /* самого старого файла может ещё не быть */ }
        for (var i = this.maxBackups - 1; i >= 1; i--) {
            try {
                fs.renameSync(this.file + '.' + i, this.file + '.' + (i + 1));
            } catch (e) { /* пропускаем отсутствующую копию */ }
        }
        fs.renameSync(this.file, this.file + '.1');
    } catch (e) {
        // Если ротация не удалась, всё равно пробуем сохранить новую запись.
    }
};

DiagnosticLog.prototype._write = function (level, event, args) {
    if (!this.file) {
        return;
    }
    try {
        var message = '';
        if (args && args.length) {
            message = util.format.apply(util, args);
        }
        if (event) {
            message = message ? '[' + event + '] ' + message : '[' + event + ']';
        }
        message = this._sanitize(message);

        var proc = this.processRef || {};
        var details = 'pid ' + (proc.pid === undefined ? '?' : proc.pid);
        if (typeof proc.uptime === 'function') {
            details += ', process uptime ' + Math.round(proc.uptime()) + 's';
        }
        if (typeof proc.memoryUsage === 'function') {
            var memory = proc.memoryUsage();
            details += ', rss ' + Math.round(memory.rss / 1048576) + 'MB' +
                ', heap ' + Math.round(memory.heapUsed / 1048576) + 'MB';
        }
        var line = '[' + new Date().toISOString() + '] [' + level + '] [' + details + '] ' +
            message.replace(/\s+$/, '') + '\n';
        var bytes = Buffer.byteLength(line, 'utf8');
        fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 448 });
        this._rotate(bytes);
        fs.appendFileSync(this.file, line, { encoding: 'utf8', mode: 384 });
    } catch (e) {
        // Диагностический журнал не должен ронять Volumio или воспроизводить
        // собственные ошибки через тот же logger.
    }
};

DiagnosticLog.prototype.info = function (message) {
    if (this.enabled) {
        this._write('INFO', '', [String(message)]);
    }
};

DiagnosticLog.prototype.attachProcessHooks = function () {
    if (!this.enabled || this._hooksAttached || !this.processRef) {
        return;
    }
    var proc = this.processRef;
    if (typeof proc.on !== 'function') {
        return;
    }
    // uncaughtExceptionMonitor только наблюдает и не меняет штатный аварийный
    // выход процесса Volumio. Для unhandledRejection подключаемся, только
    // если у процесса уже есть обработчик: без него Node сам превращает
    // отказ в uncaughtException, который поймает monitor.
    try {
        proc.on('uncaughtExceptionMonitor', this._onUncaught);
        proc.on('warning', this._onWarning);
        proc.on('exit', this._onExit);
        if (typeof proc.listenerCount === 'function' &&
            proc.listenerCount('unhandledRejection') > 0) {
            proc.on('unhandledRejection', this._onUnhandled);
            this._unhandledAttached = true;
        }
        this._hooksAttached = true;
    } catch (e) {
        this.detachProcessHooks();
    }
};

DiagnosticLog.prototype.detachProcessHooks = function () {
    var proc = this.processRef;
    if (this._hooksAttached && proc && typeof proc.removeListener === 'function') {
        proc.removeListener('uncaughtExceptionMonitor', this._onUncaught);
        proc.removeListener('warning', this._onWarning);
        proc.removeListener('exit', this._onExit);
        if (this._unhandledAttached) {
            proc.removeListener('unhandledRejection', this._onUnhandled);
            this._unhandledAttached = false;
        }
    }
    this._hooksAttached = false;
};

DiagnosticLog.prototype._attachAll = function () {
    this._attachLogger();
    this._attachConsole();
    this.attachProcessHooks();
};

DiagnosticLog.prototype._detachAll = function () {
    this._detachLogger();
    this._detachConsole();
    this.detachProcessHooks();
};

// Удаляет только собственный журнал и его пронумерованные ротации.
DiagnosticLog.prototype.clear = function () {
    if (!this.file) {
        return false;
    }
    var ok = true;
    var file = this.file;
    var base = path.basename(file);
    var escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var own = new RegExp('^' + escaped + '(?:\\.\\d+)?$');
    var files = [file];
    try {
        fs.readdirSync(path.dirname(file)).forEach(function (name) {
            if (own.test(name)) {
                files.push(path.join(path.dirname(file), name));
            }
        });
    } catch (e) {
        if (!e || e.code !== 'ENOENT') {
            ok = false;
        }
    }
    files.forEach(function (name) {
        try {
            fs.unlinkSync(name);
        } catch (e) {
            if (!e || e.code !== 'ENOENT') {
                ok = false;
            }
        }
    });
    return ok;
};

// Включает или выключает перехват. При выключении журнал и все его ротации
// очищаются; suspend() ниже снимает перехват, сохраняя уже собранные записи.
DiagnosticLog.prototype.setEnabled = function (enabled, options) {
    enabled = truthy(enabled);
    if (enabled) {
        if (!this.enabled) {
            this.enabled = true;
            this._attachAll();
            this._write('INFO', 'diagnostic logging enabled');
        } else {
            this._attachAll();
        }
        return true;
    }
    this.enabled = false;
    this._detachAll();
    if (options && options.clear === false) {
        return true;
    }
    return this.clear();
};

DiagnosticLog.prototype.suspend = function () {
    this.enabled = false;
    this._detachAll();
};

DiagnosticLog.prototype.isEnabled = function () {
    return this.enabled;
};

module.exports = DiagnosticLog;
