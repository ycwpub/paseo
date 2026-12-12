import type { NotificationSoundTheme } from "./browser-preferences";

let audio: AudioContext | undefined;
const THEME_NOTES: Record<NotificationSoundTheme, number[]> = {
  chime: [659.25, 987.77],
  soft: [523.25, 659.25],
  crystal: [880, 1318.5],
};

function getAudio() {
  if (typeof window === "undefined") return undefined;
  const Constructor =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Constructor) return undefined;
  if (!audio || audio.state === "closed") audio = new Constructor();
  return audio;
}

export async function unlockBrowserNotificationAudio(): Promise<void> {
  try {
    const context = getAudio();
    if (context?.state === "suspended") await context.resume();
  } catch {
    /* Autoplay policy or unsupported audio must not block notifications. */
  }
}

export async function playBrowserNotificationSound(
  theme: NotificationSoundTheme,
  reason = "finished",
  volume = 0.45,
): Promise<boolean> {
  if (!Number.isFinite(volume) || volume <= 0) return false;
  try {
    const context = getAudio();
    // Only a user gesture unlocks audio; never wait on a suspended context in an event handler.
    if (!context || context.state !== "running") return false;
    let notes = THEME_NOTES[theme];
    if (reason === "error") notes = [440, 349.23];
    else if (reason === "permission") notes = [587.33, 783.99, 987.77];
    const start = context.currentTime + 0.01;
    notes.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * 0.11;
      oscillator.type = theme === "soft" ? "triangle" : "sine";
      oscillator.frequency.setValueAtTime(frequency, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(Math.min(1, volume) * 0.16, at + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.24);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.addEventListener(
        "ended",
        () => {
          oscillator.disconnect();
          gain.disconnect();
        },
        { once: true },
      );
      oscillator.start(at);
      oscillator.stop(at + 0.26);
    });
    return true;
  } catch {
    return false;
  }
}
