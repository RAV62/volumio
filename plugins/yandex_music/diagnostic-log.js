'use strict';

// Постоянный журнал ошибок плагина для диагностики. Включается переключателем
// в настройках и пишется синхронно: записи должны пережить неожиданный
// перезапуск процесса Volumio, поэтому буферизация здесь не используется.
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
    this.secrets = [];
    this._hooksAttached = false;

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

DiagnosticLog.prototype._capture = function (method, args) {
    if (!this.enabled) {
        return;
    }
    var level = method === 'error' ? 'ERROR' : (method === 'warn' ? 'WARN' : 'INFO');
    this._write(level, '', args);
};

DiagnosticLog.prototype.wrapLogger = function (logger) {
    var self = this;
    if (!logger) {
        return logger;
    }
    var wrapped = Object.create(logger);
    ['info', 'warn', 'error'].forEach(function (method) {
        if (typeof logger[method] !== 'function') {
            return;
        }
        wrapped[method] = function () {
            var args = Array.prototype.slice.call(arguments);
            try {
                self._capture(method, args);
            } catch (e) { /* сбой журнала не должен мешать исходному logger */ }
            return logger[method].apply(logger, args);
        };
    });
    return wrapped;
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
        // Диагностический журнал не должен ронять плагин или воспроизводить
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
    if (typeof proc.on === 'function') {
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

DiagnosticLog.prototype.setEnabled = function (enabled) {
    enabled = truthy(enabled);
    if (enabled === this.enabled) {
        if (enabled) {
            this.attachProcessHooks();
        }
        return;
    }
    if (enabled) {
        this.enabled = true;
        this.attachProcessHooks();
        this._write('INFO', 'diagnostic logging enabled');
    } else {
        this._write('INFO', 'diagnostic logging disabled');
        this.enabled = false;
        this.detachProcessHooks();
    }
};

DiagnosticLog.prototype.isEnabled = function () {
    return this.enabled;
};

module.exports = DiagnosticLog;
