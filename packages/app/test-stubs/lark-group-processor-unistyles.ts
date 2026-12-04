import { lightTheme } from "../src/styles/theme";

type StyleFactory<T> = (theme: typeof lightTheme) => T;

function isStyleFactory<T>(styles: T | StyleFactory<T>): styles is StyleFactory<T> {
  return typeof styles === "function";
}

export const StyleSheet = {
  create<T>(styles: T | StyleFactory<T>): T {
    return isStyleFactory(styles) ? styles(lightTheme) : styles;
  },
};

export function withUnistyles<T>(component: T): T {
  return component;
}

export function useUnistyles() {
  return { theme: lightTheme, rt: {}, breakpoint: undefined };
}

export const UnistylesRuntime = {
  setTheme() {},
  themeName: "light",
};
