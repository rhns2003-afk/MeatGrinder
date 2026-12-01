// Procedural Web Audio engine loop: no external sound files are required.
export const ENGINE_AUDIO_TUNING = Object.freeze({
  masterVolume: 0.55,
  idleVolume: 0.08,
  loadedVolume: 0.1,
  idleFrequency: 38,
  maxLoadFrequency: 72,
  startSoundDuration: 1.1,
});

export class EngineAudio {
  constructor() {
    this.context = null;
    this.engineOn = false;
    this.nodes = null;
  }

  unlock() {
    if (!this.context) this.createAudioGraph();
    if (!this.context) return;
    if (this.context.state === "suspended") this.context.resume().catch(() => {});
  }

  createAudioGraph() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    const context = new AudioContextClass();
    const master = context.createGain();
    master.gain.value = 0;
    master.connect(context.destination);

    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 220;
    filter.Q.value = 0.8;
    filter.connect(master);

    const low = context.createOscillator();
    low.type = "sawtooth";
    low.frequency.value = ENGINE_AUDIO_TUNING.idleFrequency;
    const lowGain = context.createGain();
    lowGain.gain.value = 0;
    low.connect(lowGain).connect(filter);
    low.start();

    const harmonic = context.createOscillator();
    harmonic.type = "triangle";
    harmonic.frequency.value = ENGINE_AUDIO_TUNING.idleFrequency * 2;
    const harmonicGain = context.createGain();
    harmonicGain.gain.value = 0;
    harmonic.connect(harmonicGain).connect(filter);
    harmonic.start();

    const noiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const noiseData = noiseBuffer.getChannelData(0);
    for (let i = 0; i < noiseData.length; i++) noiseData[i] = Math.random() * 2 - 1;
    const noise = context.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;
    const noiseFilter = context.createBiquadFilter();
    noiseFilter.type = "bandpass";
    noiseFilter.frequency.value = 130;
    noiseFilter.Q.value = 0.7;
    const noiseGain = context.createGain();
    noiseGain.gain.value = 0;
    noise.connect(noiseFilter).connect(noiseGain).connect(master);
    noise.start();

    this.context = context;
    this.nodes = { master, filter, low, lowGain, harmonic, harmonicGain, noiseFilter, noiseGain };
  }

  setEngineOn(on, playStart = false) {
    const wasOn = this.engineOn;
    this.engineOn = on;
    if (!this.context || !this.nodes) return;

    const now = this.context.currentTime;
    const { master, lowGain, harmonicGain, noiseGain } = this.nodes;
    const idle = on ? ENGINE_AUDIO_TUNING.idleVolume : 0;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.setTargetAtTime(on ? ENGINE_AUDIO_TUNING.masterVolume : 0, now, on ? 0.12 : 0.035);
    lowGain.gain.setTargetAtTime(idle, now, 0.18);
    harmonicGain.gain.setTargetAtTime(idle * 0.48, now, 0.18);
    noiseGain.gain.setTargetAtTime(on ? 0.012 : 0, now, 0.2);

    if (on && !wasOn && playStart) this.playStartSound();
  }

  playStartSound() {
    if (!this.context || !this.nodes) return;
    const context = this.context;
    const now = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sawtooth";
    oscillator.frequency.setValueAtTime(28, now);
    oscillator.frequency.exponentialRampToValueAtTime(92, now + ENGINE_AUDIO_TUNING.startSoundDuration * 0.7);
    oscillator.frequency.exponentialRampToValueAtTime(48, now + ENGINE_AUDIO_TUNING.startSoundDuration);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.12, now + 0.12);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + ENGINE_AUDIO_TUNING.startSoundDuration);
    oscillator.connect(gain).connect(this.nodes.filter);
    oscillator.start(now);
    oscillator.stop(now + ENGINE_AUDIO_TUNING.startSoundDuration + 0.03);
  }

  update(starting, load) {
    if (!this.context || !this.nodes) return;
    const context = this.context;
    const now = context.currentTime;
    const activeLoad = this.engineOn ? Math.max(starting ? 0.25 : 0, Math.min(1, load)) : 0;
    const frequency = ENGINE_AUDIO_TUNING.idleFrequency +
      activeLoad * (ENGINE_AUDIO_TUNING.maxLoadFrequency - ENGINE_AUDIO_TUNING.idleFrequency);
    const idle = this.engineOn ? ENGINE_AUDIO_TUNING.idleVolume : 0;
    const loaded = activeLoad * ENGINE_AUDIO_TUNING.loadedVolume;

    this.nodes.low.frequency.setTargetAtTime(frequency, now, 0.12);
    this.nodes.harmonic.frequency.setTargetAtTime(frequency * 2.02, now, 0.12);
    this.nodes.lowGain.gain.setTargetAtTime(idle + loaded, now, 0.14);
    this.nodes.harmonicGain.gain.setTargetAtTime((idle + loaded) * 0.48, now, 0.14);
    this.nodes.noiseFilter.frequency.setTargetAtTime(110 + activeLoad * 100, now, 0.16);
    this.nodes.noiseGain.gain.setTargetAtTime(this.engineOn ? 0.012 + activeLoad * 0.035 : 0, now, 0.18);
  }
}
