'use strict';

// The Volumio plugin and Workbench share this one path to the audio service.
// Restarting CamillaDSP does not restart Volumio or invalidate page sessions.
const ACTIONS = Object.freeze({
  restartAudio: Object.freeze(['systemctl', 'restart', 'camilladsp.service']),
});
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_STDERR = 4000;
const RESTART_IN_FLIGHT = new WeakSet();

function controlError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

class AudioControl {
  constructor(options = {}) {
    this._spawn = options.spawn || require('child_process').spawn;
    this._execPath = options.execPath || '/usr/bin/sudo';
    this._timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    this._pending = null;
  }

  restartAudio() {
    return this._run('restartAudio');
  }

  _command(action) {
    // Volumio's plugin service already has passwordless sudo for this fixed
    // unit (the plugin uses the same direct sudo path for privileged apply).
    // A self-SSH hop needs an unrelated known_hosts entry and fails closed.
    return { file: this._execPath, args: ['-n', ...ACTIONS[action]] };
  }

  async _run(action) {
    if (this._pending) throw controlError('AUDIO_RESTARTING', 'An audio restart is already in progress');
    this._pending = action;
    try {
      await this._exec(action);
      return { ok: true, action };
    } finally {
      this._pending = null;
    }
  }

  _exec(action) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let stderr = '';
      let child;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => {
        try { if (child) child.kill('SIGKILL'); } catch (_) { /* the child may already have exited */ }
        finish(controlError('AUDIO_RESTART_TIMEOUT', 'The audio service did not confirm the restart in time'));
      }, this._timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        // No shell: every executable and every argument comes from this module.
        const command = this._command(action);
        child = this._spawn(command.file, command.args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (error) {
        finish(controlError('AUDIO_RESTART_FAILED', `Could not start the restart helper: ${error.message || error}`));
        return;
      }
      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          if (stderr.length < MAX_STDERR) stderr += String(chunk).slice(0, MAX_STDERR - stderr.length);
        });
      }
      child.once('error', (error) => finish(controlError('AUDIO_RESTART_FAILED', `Restart helper failed: ${error.message || error}`)));
      child.once('close', (code, signal) => {
        if (code === 0) { finish(); return; }
        const detail = stderr.trim().replace(/\s+/g, ' ').slice(0, 500);
        finish(controlError('AUDIO_RESTART_FAILED', `CamillaDSP restart failed (${signal ? `signal ${signal}` : `exit ${code}`})${detail ? `: ${detail}` : ''}`));
      });
    });
  }
}

function restartInProgress(control) {
  return Boolean(control && RESTART_IN_FLIGHT.has(control));
}

// A direct systemctl restart is not safe while Volumio is playing through a
// USB card: CamillaDSP can fail to reopen ALSA and leave the device wedged.
// Both settings pages use this one sequence: pause the player, restart the
// fixed unit, wait for the engine, then resume the same queue.
async function restartAudioSafely(options) {
  const settings = options || {};
  const control = settings.audioControl;
  const playback = settings.playback;
  const runtime = settings.runtime || null;
  const reconnectMs = Math.max(0, Number(settings.restartReconnectMs) || 0);
  const log = typeof settings.log === 'function' ? settings.log : function () {};
  if (!control || typeof control.restartAudio !== 'function') {
    throw controlError('AUDIO_RESTART_FAILED', 'The audio control is unavailable');
  }
  if (restartInProgress(control)) {
    throw controlError('AUDIO_RESTARTING', 'An audio restart is already in progress');
  }
  RESTART_IN_FLIGHT.add(control);
  let playbackPaused = false;
  let playbackResumed = false;
  try {
    // A test tone must never stay armed in a player which is about to restart.
    if (runtime && typeof runtime.stopTest === 'function') await runtime.stopTest('restart');
    let wasPlaying = false;
    try {
      wasPlaying = (await playback.getState()).playing === true;
    } catch (error) {
      log('warn', `playback state unavailable before restart: ${error.message || error}`);
    }
    if (wasPlaying) {
      await playback.toggle();
      let paused = await playback.getState();
      const pauseDeadline = Date.now() + 2500;
      while (paused.playing && Date.now() < pauseDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        paused = await playback.getState();
      }
      if (paused.playing) {
        throw controlError('AUDIO_RESTART_PLAYER_BUSY', 'the player did not pause; CamillaDSP was not restarted');
      }
      playbackPaused = true;
    }
    await control.restartAudio();
    let runtimeConnected = runtime ? runtime.snapshot().connected === true : false;
    const deadline = Date.now() + reconnectMs;
    while (runtime && !runtimeConnected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      runtimeConnected = runtime.snapshot().connected === true;
    }
    if (playbackPaused && runtimeConnected) {
      try {
        // The paired player is still paused; this toggles the same queue back on
        // only after CamillaDSP has a live connection.
        await playback.toggle();
        let resumed = await playback.getState();
        const resumeDeadline = Date.now() + 1000;
        while (!resumed.playing && Date.now() < resumeDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          resumed = await playback.getState();
        }
        playbackResumed = resumed.playing === true;
      } catch (error) {
        log('warn', `playback did not resume after restart: ${error.message || error}`);
      }
    }
    return {
      restarted: true,
      runtime_connected: runtimeConnected,
      playback_paused: playbackPaused,
      playback_resumed: playbackResumed,
    };
  } catch (error) {
    if (!error || !error.code) throw controlError('AUDIO_RESTART_FAILED', (error && error.message) || 'audio restart failed');
    throw error;
  } finally {
    RESTART_IN_FLIGHT.delete(control);
  }
}

module.exports = { AudioControl, restartAudioSafely, restartInProgress };
