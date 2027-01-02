# Raspberry DSP Studio: using it from the Volumio interface

You do not need CamillaGUI, YAML, a terminal or filter terminology for normal
use.

**Version 0.10.1 is an early build for hardware testing.** The plugin settings
start with a short Getting started guide, followed by the combined **Language
and updates** section and then the remaining settings. The interface switches
between Russian and English. Update checks use our GitHub repository; installing
a new version restarts Volumio and briefly interrupts playback.

In **Output settings**, **Live bypass** opens a separate window for the stages
available on the selected output. You can mark several stages and then press
**Apply**: the sound changes once and the window closes. **Cancel** discards the
whole selection without changing the sound. After Apply, the button and warnings
glow bright red. The other output sections open in separate windows with a graph
and numeric fields. The three steps later in this guide describe the standard
Volumio page, which remains available.

In 0.9.0 you can export one saved scheme from the library as JSON and import it
as a new independent copy. Import neither replaces existing schemes nor changes
the sound; SigmaDSP and SigmaStudio projects are not supported. Before a scheme
switch or a change to the live bypass selection, the sound is faded down and
then restored to its previous volume where possible. **Seamlessness is not
promised:** a short gap or click is possible, and a separate volume-restore
failure tells you to restart CamillaDSP and check the volume.

**Play/Pause** controls the Volumio player, and **Restart sound** separately
restarts CamillaDSP without rebooting Volumio. Both buttons are available on
the standard plugin settings page and in the Workbench bottom bar. A message
confirms the result, and an unavailable player is reported explicitly. After
a restart the page waits for the connection to return and reports if the
sound engine does not recover. If music is playing, Restart pauses it first
and resumes the same track after the connection returns. If playback cannot
be resumed, the interface explicitly reports that it stayed paused. Audio
settings and saved schemes are not changed. The Workbench bar also shows the
current track, audio format and quality. Every configured output, including a
silent, disabled or unrouted one, keeps its own level row.

The number of outputs follows the connected sound card. A stereo card offers
only two outputs: wider starting schemes are not offered in the Workbench, and
personal schemes for other cards are hidden without being deleted. The number
of outputs in the settings page has the same limit.

## Opening the Workbench

1. On the Raspberry DSP Studio settings page, find the **Workbench on this network** section.
2. In **Workbench sign-in password** choose how to set the PIN: **Manual** to
   enter your own four digits, or **Automatic** to have the plugin generate a new
   PIN whenever you save that section. The factory `0000` PIN is not accepted.
   Press **Save password**, then sign in on the open page with the current PIN.
   Saving signs out pages that were already open.
3. In the Workbench you can choose a scheme, edit its outputs, save and reopen
   revisions, and view calculated frequency responses. The language switch is
   in the top-right corner.

Saving a revision and previewing **do not change the sound**. To switch, press
**Review & apply**, review the scheme, revision, format and eight-output summary,
then tick the separate confirmation box and confirm. Audio may pause briefly.
The Workbench uses local-network HTTP without HTTPS; do not share the
password with other people.

## Output settings: a short summary and separate windows

Select an output on the signal map. The right column keeps its name, source,
live controls and **six summary cards**: Frequency range & filters, Equalizer,
Compressor, Gain, Delay and Polarity. Each card shows a short summary of its
current values. Select a card and a window opens over the page with a large
graph and fields for exact entry. **Done** or the close button returns you to
the summary, which updates immediately. An invalid value marks its card with a
warning.

- **Frequency range & filters (crossover).** The window plots the response of
  this filter alone. Each lower and upper band edge can use Linkwitz-Riley
  (even orders 2–16) or Butterworth (orders 1–16). Changing the family or
  order applies to that edge and redraws the graph immediately. Full-range
  outputs use no filter.
- **Equalizer (PEQ).** The window plots the combined response of all enabled
  bands and lets you edit up to 10 bands per output: peaking, low shelf or high
  shelf. Each band has its own enable switch, frequency in Hz, gain from −24 to
  +24 dB and Q from 0.1 to 20. A 0 dB band is kept but does not change the
  curve. Enabled bands appear as numbered points on the graph. Drag a point
  with a mouse or finger to change frequency horizontally and gain vertically.
  Enter exact values, Q and band type in the fields; dragging does not change
  Q or type. Press **×** on a band to remove it: a confirmation shows the band
  number, frequency and gain. After you confirm, the band disappears from the
  draft; save the revision to keep the change.
- **Compressor.** Optional and switched per output. Its window shows a
  calculated transfer curve and fields for threshold −60…0 dB, ratio 1…20,
  attack 0.1…1000 ms, release 1…5000 ms and makeup gain ±24 dB. It runs after
  crossover and PEQ and before the mandatory −1 dBFS limiter. This graph is
  nonlinear: it shows how the level changes above the threshold, and does not
  measure your signal.
- **Gain.** A window with a semicircular gauge and large dB readout for
  −24…+6 dB. Enter a number or use the slider.
- **Delay.** A window with input and output pulses and a time ruler. Delay is
  adjustable from 0 to 20 ms in 0.1 ms steps. The approximate distance in
  centimetres through air (343 m/s) is a reference estimate, not a measured
  distance to the speaker.
- **Polarity.** A window compares a normal-phase wave (0°) with an inverted
  wave (180°). This changes the sign of the signal, not its loudness.

All these edits stay in the draft. Saving and preview still do not change the
sound. Start with small changes at low volume: the graphs are calculated, and
the compressor has not yet been checked by ear or instrumentation in this
version. The older Volumio settings page does not display the new controls,
but saving from it no longer resets them.

## Copying settings to other outputs

When several outputs need the same crossover, correction or gain, you do not
have to repeat the setup by hand.

1. Open the output whose settings you want to use.
2. Press **Copy settings to other outputs…** below the live controls.
3. In the window tick the recipients. Each shows its name, source and
   enabled/disabled state. The bottom line shows how many outputs are selected.
4. Press **Copy settings**. The sound settings of the selected recipients will
   be overwritten.

The copied settings are the frequency range and crossover family/order, all PEQ
bands, compressor settings, gain, delay and polarity. **Not copied** are the
output's name, its L/R/sum source and its enabled state: recipients keep their
own name, signal route and on/off state. If the source has a validation error,
copying stays unavailable until the error is fixed. Recipient changes stay in
the draft: save the revision to keep them, then apply the scheme separately if
you want to change the sound.

## Exporting and importing one scheme

There is no one-file backup of the whole library. To back up a personal scheme,
open **Schemes** in the top bar and press **Export** in its row. Your browser
downloads a JSON containing the currently saved revision. Unsaved edits are not
included: press **Save** first. Application history and internal identifiers are
not included; a built-in template can be exported too. Repeat for every scheme
you want — this is a manual copy one scheme at a time, not a library archive.

To add a scheme from a file, press **Import scheme…** in the same window and
choose a `.json` exported from the DSP Studio library. It must be one DSP Studio
scheme and at most 200 KiB. Import creates a **new** independent scheme at
revision 1; existing schemes are not replaced, even when names match. It appears
under **My schemes** and can be opened before a separate apply. Import does not
change sound or prepare an apply plan.

**SigmaDSP/SigmaStudio** projects, arbitrary archives, XML and unrelated JSON
are not supported and are rejected: the plugin does not parse or execute those
formats. On refusal neither live sound nor the library changes. Review the
imported scheme, its outputs and filters in the Workbench before applying it to
real loudspeakers.

## Library "My schemes": deleting with confirmation

You can delete a personal scheme, not a built-in template. Open **Schemes** in
the top bar, find your scheme under **My schemes**, and press **Delete**. A
separate confirmation shows the scheme name and revision, with warnings if the
scheme is playing now or is open with unsaved edits. Press **Delete scheme**
again to confirm, or **Cancel** to leave everything unchanged.

After deletion the scheme disappears from the library; it can no longer be
opened or applied from the interface. If it is playing now, the sound continues,
but the scheme cannot be brought back from the library. Unsaved edits in that
draft are lost. A service copy of the deleted scheme is retained inside the
plugin storage only for internal integrity; there is no restore button.

## Removing an equalizer band

A stray click on **×** does not remove a band immediately. In the equalizer
window a question shows the band number, its frequency and gain, and the output
name. Press **Remove band** to confirm or **Cancel** to leave it unchanged.
A confirmed removal changes only the draft until you save the revision.

## Live levels, Mute and the noise test

Input cards show the capture format and live level, with a **Mute** button on
each input. Output cards show only their live level; the selected output's
inspector shows the same level without duplicate controls. A single test
button above the map sends noise to all enabled outputs. These controls refer
to the sound CamillaDSP is playing now, not to the saved draft. If CamillaDSP
is unavailable the level reads "no signal" and the buttons are disabled.

- **Open an output:** the green **Open** pill on its card opens the right-column
  settings; for the open output it turns amber and reads **Close**. A separate
  close cross is also available in the inspector.
- **Mute an input:** press **Mute** on the **L** or **R** input card to silence
  that input everywhere it is used; press again to restore it. The other lane
  keeps playing, including both lanes of a summed output. This changes mixer
  parameters in running CamillaDSP in memory. It neither saves nor edits the
  project; restarting CamillaDSP or applying a scheme can restore the previous
  state.
- **Test noise on all outputs:** press the wave button above the map. For about
  two seconds CamillaDSP sends the same generated −40 dBFS white noise to every
  enabled output at once. Disabled outputs stay silent. The sound can be
  audible on several channels, so start at low volume. The test does not save
  a scheme and restores the previous settings afterwards. A countdown is
  shown; Mute is unavailable until it finishes. Press **Stop test** to stop it
  early. Saving a revision does not itself stop the test; applying a scheme
  stops it automatically.

## Live bypass: temporarily skip a processing stage

Select an output and press **Live bypass** in its **Output settings** section.
A separate window opens with switches for only the stages present in that
output's actual processing: crossover filters (individually), equalizer bands,
compressor, gain, delay and polarity. An equalizer band with zero gain may not
be listed if it does not process audio.

Clicking a switch only edits the pending selection: its row says **Will be
bypassed** and the bottom of the dialog shows how many changes are selected.
You can toggle several rows, undo individual choices and settle on a final set.
**The sound does not change until you press Apply.** After **Apply**, the sound
changes once, the window closes and **Live bypass** flashes bright red. Affected
setting cards show a bypass warning, and opening such a section shows a red
warning at the top of its window. **This is a temporary listening setting:** the
saved scheme, revision and draft do not change. **Cancel** or the close button
dismisses the window without applying any of the pending changes.

**Bypassing a crossover is a separate dangerous action.** If the selection
includes any low-pass, high-pass or band-pass crossover, pressing **Apply** opens
a further window with a bright red warning. You must explicitly tick **I
understand the danger and want to bypass the crossover now**; until then,
processing does not change. Declining leaves the selection unapplied. Bypassing
a high-pass can send dangerously low frequencies to a tweeter, and bypassing
another crossover drives a driver outside its working band. The signal can
damage a loudspeaker; the warning reduces the chance of an accidental action but
does not make the bypass safe. Ordinary stages and restoring processing remain
available without this acknowledgement.

Before changing the selection, the sound is faded down through the Main fader in
CamillaDSP where available and returned to its previous volume after a successful
change. This softens the transition; it is not gapless splicing, and a short
pause, gap or click is possible. If Main is unavailable, the bypass change is
not applied and an error is shown. If a scheme was applied but its volume could
not be restored, the interface reports this separately: the sound may remain
quiet, so restart CamillaDSP and check the volume. On a scheme switch, failure
to fade down does not block the normal guarded attempt and recovery.

To restore an individual stage, reopen Live bypass, turn its switch off, select
any other desired changes and press **Apply**. **Restore all processing** returns
every bypassed stage on the output at once, with separate confirmation, and also
closes the window.

Bypass affects running CamillaDSP until you restore processing, apply a scheme,
or restart CamillaDSP. Applying a scheme clears bypass, so the saved setup then
plays again. This mechanism does not bypass the input routing, the shared safety
limiter, or a whole disabled output. Bypass does not replace Mute and is not
saved as part of the setup. Check the output and stage before enabling it:
removing compensation or a crossover can change level and tone substantially.

## Where to find it

1. Open your Volumio web interface (on the current Pi:
`http://<Volumio-IP-address>:3000/`).
2. Go to **Settings → Plugins → Installed Plugins**.
3. Enable **Raspberry DSP Studio** if needed, then press **Settings**.

At the top, choose **English** (default) or **Русский** under **Interface
language**, then press **Save language**. The page changes immediately and no
audio operation is performed. The preference is stored on the Pi.

## Step 1. Choose the sound scheme

**Output device** is detected automatically. With one matching card connected
you see a read-only line such as `U7 — 8 channels · detected automatically`.
The commissioning-only 44.1 kHz acceptance profile is not offered. With two
genuinely different cards, an ordinary selector appears instead.

Choose one installed scheme in **Speaker layout** and press **Prepare this
scheme — sound will not change**:

- **Stereo, 2-way — 4 outputs (starter)** — low-frequency drivers on outputs
  1–2 are limited above 2000 Hz and tweeters on 3–4 below 2000 Hz.
- **Stereo, 3-way — 6 outputs (starter)** — midrange 300–3000 Hz on outputs
  1–2, tweeters above 3000 Hz on 3–4 and woofers below 300 Hz on 5–6.
- **My car 6.0 — 8 channels (personal tuning)** — the verified personal tuning
  transferred from `6.0.dspproj`, with the original channel roles. This is the
  scheme currently active on this Pi.
- **Car, standard layout — 8 outputs (starter)** — a universal starting layout:
  midrange 80–2500 Hz on outputs 1–2, tweeters on 3–4, subwoofers 25–80 Hz on
  5–6 and rear speakers on 7–8. Deliberately not the personal 6.0 tuning.
- **4-way stereo pairs — 8 outputs (starter)** — a starting multi-way layout:
  upper midrange 500–2000 Hz on outputs 1–2, tweeters on 3–4, lower midrange
  120–500 Hz on 5–6 and subwoofers below 120 Hz on 7–8. Not a measured tuning.
- **Stereo 2.0 — speakers 1–2 only (safe baseline)** — transparent stereo on
  outputs 1–2, with the others silent.

Preparing **never changes the sound**. It saves your selection and writes a
separate plan. The page confirms that the scheme is prepared but not enabled.

## Step 2. Check what will play

**Playing now** is the live scheme. **Prepared scheme** is only a candidate.
When the plan is ready, **Output 1 … Output 8** explain each connection in
plain words. For personal 6.0 you see, among others:

- Output 1: `LFtw — left tweeter: frequencies above 2 kHz, delay 3.44 ms, level −10 dB.`
- Output 2: `RFtw — right tweeter: frequencies above 2 kHz, delay 3.33 ms, level −10 dB.`
- Output 3: `LFmid — left midrange: 120–2000 Hz, two equaliser corrections, delay 2.19 ms, level −3 dB.`
- Output 4: `RFmid — right midrange: 120–2000 Hz, two equaliser corrections, delay 2.08 ms, level −3 dB.`
- Output 5: `Lsub — subwoofer: below 120 Hz, level −1 dB`, carrying the summed
  left+right bass signal.
- Output 6: `Rsub — second subwoofer output`, carrying the same summed bass
  signal as output 5.
- Outputs 7 and 8: `Lrear` and `Rrear` — switched off (silence).

The interface rounds delays to 0.01 ms for readability; the live YAML contains
the exact values (3.4375, 3.3333, 2.1875 and 2.0833 ms). The note at the bottom
identifies this as your personal verified scheme, with a protective −1 dBFS
limiter and non-inverted polarity on every output.

If the plan is missing, stale or changed, return to step 1 and prepare it
again. Nothing has changed in the live sound.

## Step 3. Switch on this sound

Only this action changes live audio:

1. Check that step 2 shows the intended scheme.
2. Switch on **I confirm: switch the sound to the prepared scheme**.
3. Press **Switch to the prepared scheme**.

Keep the volume low before the first switch. Playback pauses for a few seconds
while the Pi validates the card, applies the configuration, restarts processing
and verifies live state. On a guarded failure the previous scheme is restored
automatically and the page explains why. Success is reported as “Done! The new
scheme is enabled, CamillaDSP is active, the backend verified the state.”

The confirmation switch resets after every attempt. Applying again requires a
fresh prepare and a fresh explicit confirmation.

## If the wrong scheme is playing

Compare **Playing now** in step 2. To return to personal 6.0 when it is offered
for your card, choose **My car 6.0** in step 1, prepare it, check the available
outputs, then confirm in step 3. This wider option is not offered for a stereo
card.
For troubleshooting open the separate technical section at the bottom and read
**Last switching attempt**. It is not needed for everyday use.

## Earlier versions: the 0.3.0 personal builder (historical reference)

Early versions added a personal **My schemes** builder to the main Volumio
page. The description below is kept as a record of that interface. Features it
did not have then — fine correction, live sound controls in the builder,
copying settings and deleting schemes — are now available in the separate
**Workbench** described at the beginning of this guide.

1. Choose a saved scheme under **Open my scheme**, or create one from a trusted
   basis under **New personal scheme**: stereo, four-way stereo pairs, standard
   car layout, or personal 6.0. Creating it immediately saves revision 1 of
   the new scheme; the built-in schemes and the active tuning are not changed.
2. **Name and note** renames the personal scheme and saves that separately.
   Each of the eight outputs has its own card: enable the speaker, give it a
   name, choose left/right/sum, full range or lowpass/highpass/bandpass, enter
   low and high frequencies, gain and delay, and choose polarity. A disabled
   output needs no source.
3. **Saving one card does not save unsaved fields in other cards.** A successful
   save creates the next immutable revision; the previous one stays in storage.
   A save based on an older revision is refused, leaving saved data intact:
   reopen the scheme, check the values and try again.
4. If the chosen basis contained fine equaliser corrections, the builder lists
   the omitted bands and puts a warning in the note. This is the deliberate 7.0
   boundary: the new scheme is not an exact copy of personal 6.0 when those
   corrections existed.
5. The **saved revision preview** explains what is enabled and which
   frequencies, gain, delay, polarity and sum are assigned. It describes only
   saved data, never unsaved card fields. After reloading the page, open your
   scheme again.
6. Saving and previewing a personal scheme **never stop CamillaDSP or switch
   sound**. Apply only after checking the scheme, revision, output format and
   channel list and confirming the action.

## What has been checked and what has not

Version 0.10.1 is an early build for testing on different hardware. It has been
checked by 72 Node.js tests and in a real browser. Version 0.10.1 is installed on
our Volumio 4.264 bench (Raspberry Pi 3B+, armhf). Both real buttons on the
standard plugin settings page worked: Play/Pause started a track and then paused
it, while Restart sound restarted CamillaDSP during playback. CamillaDSP's PID
changed from 978 to 2256, the SHA-256 of `active.yml` did not change, music kept
playing and the interface reported success. We also rechecked Restart during
playback in the Workbench: the PID changed from 2256 to 2424, the same track
remained in the playing state and output levels were nonzero. There were no page
or HTTP errors. If playback cannot be resumed, the interface reports that it
stayed paused. Sound by ear, acoustic measurements and long-term
stability were not tested. Other ordinary USB cards, a fresh official image,
other DACs, boards
and Volumio versions still need testing. Graphs are calculated from the scheme,
not measured in your
room or car. The compressor, delays, polarity and live bypass have software and
interface checks, but those do not replace extended listening and acoustic
measurement. The Workbench uses local-network HTTP without HTTPS. Keep the
password private.

See the [README](README.md) for installation, limitations, a tester checklist
and documentation links, including the [Russian user guide](USER-GUIDE.ru.md).
