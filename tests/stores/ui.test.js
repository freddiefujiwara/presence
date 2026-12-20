import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useUiStore } from "../../src/stores/ui";

describe("ui store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  it("defaults to the dark theme", () => {
    const store = useUiStore();
    expect(store.theme).toBe("dark");
    store.applyToDocument();
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("restores a stored light theme", () => {
    localStorage.setItem("presence-theme", "light");
    setActivePinia(createPinia());
    const store = useUiStore();
    expect(store.theme).toBe("light");
    store.applyToDocument();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("toggles the theme, persisting and applying it", () => {
    const store = useUiStore();
    store.toggleTheme();
    expect(store.theme).toBe("light");
    expect(localStorage.getItem("presence-theme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    store.toggleTheme();
    expect(store.theme).toBe("dark");
    expect(localStorage.getItem("presence-theme")).toBe("dark");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });
});
