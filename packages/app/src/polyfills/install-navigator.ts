import { polyfillNavigator } from "./navigator";

// Xterm's native headless runtime reads navigator while Expo Router evaluates
// the route tree. Install the React Native navigator shape before the router loads.
polyfillNavigator();
