import { describe, expect, it } from "vitest";
import { renderLaunchAgent, renderSystemdUnit } from "./autostart.js";

const options = {
  nodePath: "/usr/local/bin/node",
  runnerPath: "/tmp/agg/aggregator-runner.mjs",
  runtimePath: "/tmp/agg/runtime.json",
  outLog: "/tmp/agg/out.log",
  errLog: "/tmp/agg/err.log",
  label: "local.paseo.model-aggregator",
};

describe("renderLaunchAgent", () => {
  it("embeds node, runner, runtime env and logs", () => {
    const plist = renderLaunchAgent(options);
    expect(plist).toContain("<key>Label</key>");
    expect(plist).toContain("local.paseo.model-aggregator");
    expect(plist).toContain("/usr/local/bin/node");
    expect(plist).toContain("aggregator-runner.mjs");
    expect(plist).toContain("AGGREGATOR_RUNTIME");
    expect(plist).toContain("runtime.json");
    expect(plist).toContain("<key>RunAtLoad</key><true/>");
    expect(plist).toContain("<key>KeepAlive</key><true/>");
    expect(plist).toContain("out.log");
    expect(plist).toContain("err.log");
  });

  it("escapes XML-sensitive characters in paths", () => {
    const plist = renderLaunchAgent({ ...options, runnerPath: "/tmp/a&b<x>/runner.mjs" });
    expect(plist).toContain("/tmp/a&amp;b&lt;x&gt;/runner.mjs");
    expect(plist).not.toContain("/tmp/a&b<x>");
  });
});

describe("renderSystemdUnit", () => {
  it("renders a user service with restart and runtime env", () => {
    const unit = renderSystemdUnit(options);
    expect(unit).toContain("[Unit]");
    expect(unit).toContain("Description=Paseo transparent model aggregator");
    expect(unit).toContain("ExecStart=");
    expect(unit).toContain("/usr/local/bin/node");
    expect(unit).toContain("aggregator-runner.mjs");
    expect(unit).toContain("Environment=AGGREGATOR_RUNTIME=/tmp/agg/runtime.json");
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("WantedBy=default.target");
    expect(unit).toContain("StandardOutput=append:/tmp/agg/out.log");
  });

  it("quotes executable paths containing spaces", () => {
    const unit = renderSystemdUnit({ ...options, nodePath: "/Applications/Node App/node" });
    expect(unit).toContain('ExecStart="/Applications/Node App/node"');
  });
});
