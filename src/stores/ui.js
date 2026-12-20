import { defineStore } from "pinia";

const THEME_KEY = "presence-theme";

export const useUiStore = defineStore("ui", {
  state: () => ({
    theme:
      globalThis.localStorage?.getItem(THEME_KEY) === "light"
        ? "light"
        : "dark",
  }),
  actions: {
    applyToDocument() {
      const root = document.documentElement;
      if (this.theme === "light") {
        root.setAttribute("data-theme", "light");
      } else {
        root.removeAttribute("data-theme");
      }
    },
    toggleTheme() {
      this.theme = this.theme === "light" ? "dark" : "light";
      globalThis.localStorage?.setItem(THEME_KEY, this.theme);
      this.applyToDocument();
    },
  },
});
