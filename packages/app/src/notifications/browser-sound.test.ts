import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("plays distinct themes and reasons with clamped gain, and treats zero volume as silence", async () => {
  const frequencies: number[] = [];
  const types: string[] = [];
  const peaks: number[] = [];
  class Context {
    state = "running";
    currentTime = 1;
    destination = {};
    createOscillator() {
      const oscillator = {
        type: "sine",
        frequency: {
          setValueAtTime: (frequency: number) => frequencies.push(frequency),
        },
        connect: () => {},
        disconnect: () => {},
        addEventListener: () => {},
        start: () => types.push(oscillator.type),
        stop: () => {},
      };
      return oscillator;
    }
    createGain() {
      return {
        gain: {
          setValueAtTime: () => {},
          exponentialRampToValueAtTime: (peak: number) => peaks.push(peak),
        },
        connect: () => {},
        disconnect: () => {},
      };
    }
  }
  vi.stubGlobal("window", { AudioContext: Context });
  const { playBrowserNotificationSound } = await import("./browser-sound");
  expect(await playBrowserNotificationSound("soft", "finished", 0)).toBe(false);
  expect(frequencies).toEqual([]);
  expect(await playBrowserNotificationSound("soft", "finished", 0.5)).toBe(true);
  expect(frequencies).toEqual([523.25, 659.25]);
  expect(types).toEqual(["triangle", "triangle"]);
  expect(Math.max(...peaks)).toBe(0.08);
  frequencies.length = 0;
  expect(await playBrowserNotificationSound("crystal", "permission", 2)).toBe(true);
  expect(frequencies).toEqual([587.33, 783.99, 987.77]);
  frequencies.length = 0;
  expect(await playBrowserNotificationSound("chime", "error", 0.4)).toBe(true);
  expect(frequencies).toEqual([440, 349.23]);
});

it("does not stall notifications on a suspended audio context and unlocks only via the gesture path", async () => {
  const resume = vi.fn();
  class Context {
    state = "suspended";
    resume = resume;
  }
  vi.stubGlobal("window", { AudioContext: Context });
  const { playBrowserNotificationSound, unlockBrowserNotificationAudio } =
    await import("./browser-sound");
  expect(await playBrowserNotificationSound("chime")).toBe(false);
  expect(resume).not.toHaveBeenCalled();
  await unlockBrowserNotificationAudio();
  expect(resume).toHaveBeenCalledTimes(1);
});
