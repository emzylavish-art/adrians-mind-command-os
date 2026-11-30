// Apply the saved appearance before the page or its embedded workspace paints.
(() => {
  const host = location.hostname;
  // Deployment and team hosts do not receive the production session cookie.
  if (host.endsWith(".vercel.app") && host !== "adrians-mind.vercel.app" && host.startsWith("adrians-mind")) {
    location.replace("https://adrians-mind.vercel.app" + location.pathname + location.search + location.hash);
    return;
  }
  const scheme = window.matchMedia("(prefers-color-scheme: dark)");
  function apply() {
    let choice;
    try { choice = localStorage.getItem("amcos.theme.v1"); } catch { /* Browser storage is optional. */ }
    const light = choice === "light" || (choice === "system" && !scheme.matches);
    document.documentElement.dataset.theme = light ? "light" : "dark";
    document.documentElement.style.colorScheme = light ? "light" : "dark";
  }
  apply();
  scheme.addEventListener("change", apply);
  window.addEventListener("storage", apply);
})();
