let audioCtx: AudioContext | null = null;

export function playAlarmBeep(kind: 'alarm' | 'fault' | 'recovered' = 'alarm'): void {
  try {
    const AudioContextClass =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioCtx) {
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }

    const now = audioCtx.currentTime;
    const playTone = (freq: number, startOffset: number, duration: number, gainPeak = 0.14) => {
      if (!audioCtx) return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = kind === 'recovered' ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(gainPeak, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    if (kind === 'recovered') {
      playTone(587.33, 0, 0.15, 0.1);
      playTone(880, 0.16, 0.22, 0.1);
    } else if (kind === 'fault') {
      playTone(720, 0, 0.14, 0.16);
      playTone(540, 0.18, 0.14, 0.16);
      playTone(720, 0.36, 0.2, 0.16);
    } else {
      playTone(880, 0, 0.15, 0.14);
      playTone(880, 0.2, 0.18, 0.14);
    }
  } catch {
    // Ignore autoplay restrictions before user gesture
  }
}
