import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("all plugin and connection surfaces resolve publisher-brand imagery instead of letter placeholders", () => {
  const kimi = read("../../components/mind/kimi-device-connect.tsx");
  const services = read("../../components/mind/service-board.tsx");
  const styles = read("../../components/mind/gpt-shell.css");
  assert.match(kimi, /componentPublisherImage/);
  assert.match(kimi, /PluginLogo image={plugin.image} source={plugin.href}/);
  assert.match(kimi, /PluginLogo source={item.source}/);
  assert.doesNotMatch(kimi, />No logo</);
  assert.match(services, /knownBrandLogo\(host\) \|\| officialFaviconUrl\(host\)/);
  assert.match(services, /ConnectionMark host={server.host}/);
  assert.match(services, /ConnectionMark host={provider.host}/);
  assert.match(styles, /\.plugin-catalog \.plugin-link/);
});
