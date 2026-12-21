import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

// Materialize the nested route so direct visits to GitHub Pages don't
// depend on which site's 404 fallback handles the request.
const out = process.argv[2];
await mkdir(join(out, "list"), { recursive: true });
await copyFile(join(out, "index.html"), join(out, "list", "index.html"));
