const CUSTOM_SOUND_PATHS = {
  faaah: '/faaah.mp3',
  'among-us': '/among-us-role.mp3',
  what: '/what-meme.mp3',
  sus: '/sus-meme.mp3',
} as const;

export type CustomSoundId = keyof typeof CUSTOM_SOUND_PATHS;
export type SoundPresetId = CustomSoundId | 'bell' | 'marimba' | 'glass' | 'ping' | 'drop';

export const SOUND_PRESETS: Array<{ id: SoundPresetId; label: string }> = [
  { id: 'faaah', label: 'Faaah (Custom)' },
  { id: 'among-us', label: 'Among Us Role (Custom)' },
  { id: 'what', label: 'What Meme (Custom)' },
  { id: 'sus', label: 'Sus Meme (Custom)' },
  { id: 'bell', label: 'Soft Bell' },
  { id: 'marimba', label: 'Warm Marimba' },
  { id: 'glass', label: 'Crystal Glass' },
  { id: 'ping', label: 'Subtle Ping' },
  { id: 'drop', label: 'Gentle Drop' },
];

const PRESET_KEY = 'ddl_sound_preset';
let audioCtx: AudioContext | null = null;
const customAudioCache = new Map<CustomSoundId, HTMLAudioElement>();

function isCustomSound(id: SoundPresetId): id is CustomSoundId {
  return id in CUSTOM_SOUND_PATHS;
}

function getCustomAudio(id: CustomSoundId): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  let el = customAudioCache.get(id);
  if (!el) {
    el = new Audio(CUSTOM_SOUND_PATHS[id]);
    el.preload = 'auto';
    el.volume = 0.85;
    customAudioCache.set(id, el);
  }
  return el;
}

function playCustomSound(id: CustomSoundId, fallbackKind: 'ddl' | 'data'): void {
  const el = getCustomAudio(id);
  if (!el) {
    const ctx = getAudioContext();
    if (ctx) playPreset(ctx, 'bell', fallbackKind);
    return;
  }
  el.currentTime = 0;
  el.play().catch(() => {
    const ctx = getAudioContext();
    if (ctx) playPreset(ctx, 'bell', fallbackKind);
  });
}

export function getSoundPreset(): SoundPresetId {
  const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(PRESET_KEY) : null;
  return SOUND_PRESETS.some((p) => p.id === saved) ? (saved as SoundPresetId) : 'faaah';
}

export function setSoundPreset(id: SoundPresetId): void {
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(PRESET_KEY, id);
  }
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => undefined);
  }
  return audioCtx;
}

function playNote(
  ctx: AudioContext,
  freq: number,
  startAt: number,
  duration: number,
  peakGain = 0.08,
  overtoneRatio = 2,
  overtoneMix = 0.18,
  endFreq?: number
): void {
  const osc = ctx.createOscillator();
  const harmonic = ctx.createOscillator();
  const gain = ctx.createGain();
  const harmonicGain = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, startAt);
  if (endFreq) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, startAt + duration * 0.85);
  }

  harmonic.type = 'sine';
  harmonic.frequency.setValueAtTime(freq * overtoneRatio, startAt);
  harmonicGain.gain.setValueAtTime(overtoneMix, startAt);

  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.linearRampToValueAtTime(peakGain, startAt + 0.016);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

  osc.connect(gain);
  harmonic.connect(harmonicGain);
  harmonicGain.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startAt);
  harmonic.start(startAt);
  osc.stop(startAt + duration + 0.02);
  harmonic.stop(startAt + duration + 0.02);
}

function playPreset(ctx: AudioContext, preset: SoundPresetId, kind: 'ddl' | 'data'): void {
  const now = ctx.currentTime;
  const isData = kind === 'data';

  switch (preset) {
    case 'marimba':
      if (isData) {
        playNote(ctx, 440, now, 0.24, 0.085, 3, 0.08);
        playNote(ctx, 554.37, now + 0.08, 0.32, 0.085, 3, 0.08);
      } else {
        playNote(ctx, 523.25, now, 0.22, 0.08, 3, 0.08);
        playNote(ctx, 659.25, now + 0.07, 0.24, 0.08, 3, 0.08);
        playNote(ctx, 783.99, now + 0.14, 0.34, 0.085, 3, 0.08);
      }
      break;
    case 'glass':
      if (isData) {
        playNote(ctx, 1046.5, now, 0.38, 0.06, 2.5, 0.14);
        playNote(ctx, 1318.5, now + 0.09, 0.45, 0.06, 2.5, 0.14);
      } else {
        playNote(ctx, 1174.66, now, 0.42, 0.055, 2.5, 0.14);
        playNote(ctx, 1567.98, now + 0.08, 0.5, 0.06, 2.5, 0.14);
      }
      break;
    case 'ping':
      playNote(ctx, isData ? 698.46 : 880, now, 0.36, 0.075, 2, 0.08);
      break;
    case 'drop':
      playNote(ctx, isData ? 620 : 780, now, 0.28, 0.08, 2, 0.05, isData ? 420 : 980);
      break;
    case 'bell':
    default:
      if (isData) {
        playNote(ctx, 659.25, now, 0.3, 0.075);
        playNote(ctx, 880.0, now + 0.09, 0.44, 0.08);
      } else {
        playNote(ctx, 783.99, now, 0.34, 0.07);
        playNote(ctx, 987.77, now + 0.065, 0.36, 0.07);
        playNote(ctx, 1174.66, now + 0.13, 0.48, 0.08);
      }
      break;
  }
}

let toggleAudio: HTMLAudioElement | null = null;

/** Play the mode-switch sound effect when changing workspace modes. */
export function playToggleSound(): void {
  if (typeof Audio === 'undefined') return;
  if (!toggleAudio) {
    toggleAudio = new Audio('/toggle-woosh.wav');
    toggleAudio.preload = 'auto';
    toggleAudio.volume = 0.85;
  }
  toggleAudio.currentTime = 0;
  toggleAudio.play().catch(() => undefined);
}

/** Unlock audio on user gesture and play the active preset chime. */
export function unlockAudio(playConfirm = false): void {
  const preset = getSoundPreset();
  if (isCustomSound(preset)) {
    if (playConfirm) playCustomSound(preset, 'ddl');
    else getCustomAudio(preset)?.load();
    return;
  }
  const ctx = getAudioContext();
  if (ctx && playConfirm) {
    playPreset(ctx, preset, 'ddl');
  }
}

/** Preview a specific preset sound immediately. */
export function previewAlertSound(preset: SoundPresetId): void {
  if (isCustomSound(preset)) {
    playCustomSound(preset, 'ddl');
    return;
  }
  const ctx = getAudioContext();
  if (ctx) {
    playPreset(ctx, preset, 'ddl');
  }
}

/** Play active preset chime for DDL or Data (UPDATE/DELETE) changes. */
export function playAlertSound(kind: 'ddl' | 'data'): void {
  const preset = getSoundPreset();
  if (isCustomSound(preset)) {
    playCustomSound(preset, kind);
    return;
  }
  const ctx = getAudioContext();
  if (!ctx) return;
  playPreset(ctx, preset, kind);
}

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'default') {
    return Notification.requestPermission();
  }
  return Notification.permission;
}

export function showDesktopNotification(title: string, body: string, onClick?: () => void): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, {
      body,
      icon: '/icon-192.svg',
      tag: title,
    });
    if (onClick) {
      n.onclick = () => {
        window.focus();
        onClick();
        n.close();
      };
    }
  } catch {
    /* ignore in environments where Notification constructor is restricted */
  }
}
