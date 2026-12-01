export const VISUAL_DESTINATIONS = [
  { label: "Chat home", view: "command", ready: "#command-home" },
  { label: "Build", view: "build", ready: '[aria-label="Build sections"]' },
  { label: "Trading", view: "trading", heading: "Paper trading desk" },
  { label: "Dashboard", view: "dashboard", heading: "Command Nexus" },
  { label: "Intelligence", view: "code", heading: "Intelligence" },
  { label: "Intelligence Layer", view: "intelligence", heading: "EVE" },
  { label: "Research", view: "research", heading: "Research" },
  { label: "Projects", view: "projects", heading: "Projects" },
  { label: "Library", view: "files", heading: "Library" },
  { label: "Plugins & connections", view: "connected", heading: "Plugins & connections" },
  { label: "Scheduled", view: "scheduled", heading: "Scheduled" },
  { label: "Bots & agents", view: "agents", heading: "Bots & agents" },
  { label: "Tools", view: "tools", heading: "Tools" },
  { label: "Skills", view: "skills", heading: "Skills" },
  { label: "Runs", view: "runs", heading: "Agent runs" },
  { label: "Memory", view: "memory", heading: "Memory" },
  { label: "Activity", view: "activity", heading: "Activity" },
  { label: "Help", view: "help", heading: "Help center" },
  { label: "Settings", view: "settings", heading: "Settings" },
];
/** A destination counts only when both its route identity and ready content are visible. */
export async function verifyDestination(page, destination, timeout = 15_000) {
  if (!destination || !/^[a-z-]+$/.test(destination.view)) throw new Error("Unknown visual destination.");
  await page.locator(`#mind-workspace[data-view="${destination.view}"]`).waitFor({ state: "visible", timeout });
  if (destination.heading) await page.locator("main").getByRole("heading", { name: destination.heading, exact: true }).first().waitFor({ state: "visible", timeout });
  else await page.locator(destination.ready).first().waitFor({ state: "visible", timeout });
  await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"]'), undefined, { timeout });
  return { verified: true, view: destination.view, ready: destination.heading || destination.ready, url: page.url(), scope: "screen shell and specified ready content; does not prove every asynchronous service" };
}
