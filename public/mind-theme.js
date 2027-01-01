// Apply the saved appearance before the page or its embedded workspace paints.
(() => {
  // Keep non-production adrians-mind*.vercel.app preview hosts directly accessible for preview QA.
  const scheme = window.matchMedia("(prefers-color-scheme: dark)");
  function apply() {
    let choice;
    let osChoice;
    try {
      osChoice = localStorage.getItem("adrian:os-theme");
      choice = localStorage.getItem("amcos.theme.v1");
    } catch { /* Browser storage is optional. */ }
    const validOs = osChoice === "obsidian" || osChoice === "graphite" || osChoice === "daylight";
    const adrianTheme = validOs
      ? osChoice
      : (choice === "light" || (choice === "system" && !scheme.matches) ? "daylight" : "obsidian");
    const light = adrianTheme === "daylight";
    document.documentElement.dataset.theme = light ? "light" : "dark";
    document.documentElement.dataset.adrianTheme = adrianTheme;
    document.documentElement.style.colorScheme = light ? "light" : "dark";
  }
  apply();
  scheme.addEventListener("change", apply);
  window.addEventListener("storage", apply);
})();
