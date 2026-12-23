(function () {
  var key = "git-hunk.theme";
  var preference = "dark";
  try {
    var saved = window.localStorage.getItem(key);
    if (saved === "dark" || saved === "light" || saved === "system") preference = saved;
  } catch (error) {
    /* localStorage 不可用时沿用默认深色。 */
  }
  var resolved = preference;
  if (preference === "system") {
    try {
      resolved = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
    } catch (error) {
      resolved = "dark";
    }
  }
  var root = document.documentElement;
  root.setAttribute("data-theme", resolved);
  root.style.colorScheme = resolved;
})();
