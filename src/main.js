import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./style.css";
import { isStagingBuild, showStagingBanner } from "./staging-banner.js";

if (isStagingBuild(import.meta.env)) {
  showStagingBanner(document);
}

const app = createApp(App);
app.use(createPinia());
app.mount("#app");
