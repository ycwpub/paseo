// A packaged Electron Helper accidentally launched without Node mode forwards
// its script arguments to the desktop. These are internal tasks, never GUI requests.
export function isInternalArkLaunchRequest(argv: string[]): boolean {
  const entryIndex = argv.findIndex((arg) =>
    /(?:^|\/)server\/ark\/ark-launcher\.(?:js|ts)$/.test(arg.replaceAll("\\", "/")),
  );
  if (entryIndex < 1) return false;
  const separator = argv.indexOf("--", entryIndex + 1);
  if (separator < 0) return false;
  // Chromium's second-instance argv can hoist switches ahead of the script and
  // leave their values after it. Never require the original flag/value order.
  const launchOptions = argv.slice(1, separator);
  return ["--paseo-home", "--connection", "--agent"].every((flag) =>
    launchOptions.some((arg) => arg === flag || arg.startsWith(`${flag}=`)),
  );
}
